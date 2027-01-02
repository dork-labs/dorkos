/**
 * DOR-4832: a run handed to the relay carries its approved connector reads, the same rules a
 * direct run gets, so a Never ask run on the relay can make the read its card approved.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { PublishResult, RelayCore } from '@dorkos/relay';
import { pulseSchedules, type Db } from '@dorkos/db';
import { createAwakeClock } from '@dorkos/shared/awake-clock';
import { createTestDb } from '@dorkos/test-utils/db';
import { runtimeRegistry } from '../../core/runtime-registry.js';
import { resolveRunSession } from '../session/sticky-session.js';
import { TaskStore } from '../task-store.js';
import { RunAccounting } from '../run-accounting.js';
import { dispatchRunViaRelay } from '../relay-dispatch.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../rooms/reseat/required-launch-store.js';

const LIST = 'linear:LINEAR_LIST_LINEAR_ISSUES';
const RULE = 'mcp__dorkos__connectors_execute_read(conn-northwind:rev-list)';

let db: Db;
let store: TaskStore;

beforeEach(() => {
  db = createTestDb();
  runtimeRegistry.setDb(db);
  store = new TaskStore(db);
});

describe('a relayed run’s approved connector reads', () => {
  it('rides the relay message with the rule the gate honors', async () => {
    const published: unknown[] = [];
    const relay = {
      publish: vi.fn(async (...args: unknown[]): Promise<PublishResult> => {
        published.push(args);
        return { messageId: 'm', deliveredTo: 1 };
      }),
    } as unknown as RelayCore;
    const { id } = store.createTask({
      name: 'northwind-triage',
      description: 'Triage Northwind issues',
      prompt: 'Triage Northwind issues.',
      cron: '0 8 * * *',
      agentId: 'agent-northwind',
      permissionMode: 'dontAsk',
      filePath: '/tmp/tasks/northwind-triage/SKILL.md',
    });
    db.update(pulseSchedules)
      .set({
        requestedConnectorReads: JSON.stringify([LIST]),
        approvedConnectorReads: JSON.stringify([
          {
            request: LIST,
            connectionId: 'conn-northwind',
            operationRevisionId: 'rev-list',
            agentId: 'agent-northwind',
          },
        ]),
      })
      .where(eq(pulseSchedules.id, id))
      .run();
    const task = store.getTask(id)!;
    const run = store.createRun(id, 'scheduled');
    store.recordRunExecution(run.id, { runtime: 'claude-code' });
    const clock = createAwakeClock();
    await dispatchRunViaRelay(
      {
        store,
        relay,
        runs: new RunAccounting(store, clock),
        resolveCwd: async () => '/tmp',
        noReceiverRetryMs: 1,
        clock,
      },
      task,
      run,
      { runtimeType: 'claude-code', capabilities: undefined, settings: {} },
      resolveRunSession(store, task, { runtimeType: 'claude-code' })
    );
    clock.dispose();
    expect(JSON.stringify(published)).toContain(RULE);
  });
});

/**
 * The anonymous `schedule_created` usage event (DOR-5002): one per schedule
 * actually created, naming only its rough cadence and whether it is global or
 * an agent's; a refused create sends nothing. Same real store, real file and
 * sealed homes as `create-task-folder.test.ts`.
 */
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeshCore } from '@dorkos/mesh';
import type { CreateTaskInput } from '@dorkos/shared/schemas';
import type { TelemetryEventInput } from '@dorkos/shared/telemetry-events';
import { createTestDb } from '@dorkos/test-utils/db';
import { TaskStore } from '../../task-store.js';
import { createScheduledTask } from '../create-task.js';
import { registerClaudeCodeFacts } from '../../../../startup/register-claude-code-facts.js';
import { useRealComputerReads } from '../../../runs/__tests__/computer-reads.fixture.js';
import { setProductEventSink } from '../../../../lib/telemetry-events/product-events.js';

useRealComputerReads();
registerClaudeCodeFacts();

let root: string;
let dorkHome: string;
let agentPath: string;
let store: TaskStore;
let agents: { id: string; projectPath: string }[];
let events: TelemetryEventInput[];
const mesh = {
  listWithPaths: () => agents,
  getProjectPath: (id: string) => agents.find((agent) => agent.id === id)?.projectPath,
} as unknown as MeshCore;

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'schedule-usage-')));
  const home = path.join(root, 'home');
  dorkHome = path.join(home, '.dork');
  agentPath = path.join(dorkHome, 'agents', 'scout');
  await fs.mkdir(agentPath, { recursive: true });
  vi.stubEnv('HOME', home);
  vi.stubEnv('DORK_HOME', dorkHome);
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(root, 'claude'));
  vi.stubEnv('DORKOS_TEST_RUNTIME', 'true');
  agents = [{ id: 'scout', projectPath: agentPath }];
  store = new TaskStore(createTestDb());
  events = [];
  setProductEventSink((e) => events.push(e));
});

afterEach(async () => {
  setProductEventSink(null);
  store.close();
  vi.unstubAllEnvs();
  await fs.rm(root, { recursive: true, force: true });
});

/** Create a daily global schedule, as a person (`trusted`) or as the scout agent. */
function create(trusted: boolean) {
  return createScheduledTask(
    {
      store,
      registrar: { syncTask: vi.fn() } as never,
      dorkHome,
      defaultTimezone: () => 'UTC',
      meshCore: mesh,
    },
    {
      input: {
        name: 'Nightly sweep',
        description: 'Sweep',
        prompt: 'Sweep.',
        cron: '0 3 * * *',
        target: 'global',
        runtime: 'claude-code',
        permissionMode: 'acceptEdits',
        reason: 'The backlog needs sweeping.',
      } as CreateTaskInput,
      trusted,
      callerIsOurAgent: !trusted,
      modeGranted: true,
      callerAgentPath: agentPath,
      proposal: { sessionId: 'fixture-session', agentPath },
    }
  );
}

describe('schedule_created usage event', () => {
  it('reports a daily global schedule by cadence and target only', async () => {
    const outcome = await create(true);
    expect(outcome.ok).toBe(true);

    expect(events).toEqual([
      { event: 'schedule_created', properties: { cadence: 'daily', target: 'global' } },
    ]);
  });

  it('sends nothing for a create it refuses', async () => {
    // The agent asking has no registered home, so its global schedule is refused.
    agents = [];
    expect(await create(false)).toMatchObject({ ok: false, status: 403 });

    expect(events).toEqual([]);
  });
});

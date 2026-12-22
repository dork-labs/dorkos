/**
 * The run reads mark the reader only when a run they hand back may hold outside words
 * (fewer-asks §6): a clean run's summary is the team's own, a marked run's can quote what it read,
 * and a run with no stored hold, or no chat at all, fails closed and marks.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import type { TaskRun } from '@dorkos/shared/schemas';
import type { AgentToolDeps } from '../../../core/agent-tool-kit/agent-tool-kit.js';
import { ApprovalService } from '../../../core/approvals/index.js';
import { eventFanOut } from '../../../core/event-fan-out.js';
import {
  composeRegistry,
  initCapabilityTierGate,
  resetCapabilityTierGate,
  resetPermissionGate,
} from '../../../core/capabilities/index.js';
import { initPermissionGate } from '../../../core/capabilities/permission-enforcement.js';
import { runHoldsOutsideText } from '../../../core/turn-power/chat-outside-words.js';
import {
  markRunningTurnOutsider,
  marksOf,
  recordTurnLevels,
} from '../../../core/turn-power/turn-levels.js';
import { marksHold } from '../../../core/turn-power/turn-marks.js';
import { setContinuationHoldDb } from '../../../core/turn-power/continuation-hold.js';
import { resetChosenTurns } from '../../../core/turn-power/full-autonomy.js';
import { resetLiveOutsiderTurns } from '../../../core/turn-power/live-outsider-turns.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { composeDorkOsToolServer } from '../../../../startup/agent-tool-reach/in-session-tools.js';
import { createTaskToolReach } from '../../../../startup/agent-tool-reach/task-tool-reach.js';
import {
  clearTestHomes,
  registerEveryFolderAsHome,
} from '../../../core/agent-identity/__tests__/agent-home-fixture.js';
import {
  setTaskViewReader,
  taskViewDomain,
  type TaskViewReader,
} from '../../view/task-view-capabilities.js';

const ANA_HOME = '/agents/ana';
const ANA = { agentPath: ANA_HOME, displayName: 'Ana', createdAt: '2026-11-17T12:00:00.000Z' };

let counter = 0;
const fresh = (name: string) => `run-read-marks-${name}-${(counter += 1)}`;
const held = (chat: string) => marksHold(marksOf(chat, ANA_HOME));

/** Run one turn in a chat set to Full autonomy, so its level and hold are recorded. */
async function ranAtFull(sessionId: string) {
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'bypassPermissions'
  );
  for await (const _event of runtime.sendMessage(sessionId, 'hi')) {
    // drain
  }
}

/** A run of a global schedule whose own turn ran in `sessionId`. */
function runIn(sessionId: string | null): TaskRun {
  return {
    id: fresh('run'),
    scheduleId: 's-global',
    status: 'completed',
    startedAt: '2026-11-25T00:00:00.000Z',
    finishedAt: null,
    durationMs: null,
    outputSummary: 'Watered the garden.',
    error: null,
    sessionId,
    trigger: 'scheduled',
  } as TaskRun;
}

/** A run whose turn ran clean, and one whose turn read outside words. */
async function cleanRun() {
  const chat = fresh('clean');
  await ranAtFull(chat);
  return runIn(chat);
}
async function markedRun() {
  const chat = fresh('marked');
  await ranAtFull(chat);
  markRunningTurnOutsider(chat, ANA_HOME, { kind: 'web', tool: 'WebFetch' });
  return runIn(chat);
}

beforeEach(() => {
  registerEveryFolderAsHome();
  resetChosenTurns();
  resetLiveOutsiderTurns();
  setContinuationHoldDb(createTestDb());
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  initCapabilityTierGate({ approvals: new ApprovalService(createTestDb()) });
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => undefined,
  });
});

afterEach(() => {
  resetCapabilityTierGate();
  resetPermissionGate();
  vi.restoreAllMocks();
  setTaskViewReader(undefined);
  setContinuationHoldDb(undefined);
  resetChosenTurns();
  resetLiveOutsiderTurns();
  clearTestHomes();
});

describe('tasks.view_runs and tasks.view_run', () => {
  function readerOf(runs: TaskRun[], withCheck = true): TaskViewReader {
    return {
      listTasks: async () => [],
      connectorReads: async () => null,
      scheduleOwners: () => new Map([['s-global', null]]),
      listRuns: () => runs,
      getRun: (id) => runs.find((run) => run.id === id) ?? null,
      agentIdOfHome: () => undefined,
      templates: async () => [],
      // As the boot wires it (`routes/task-view-reader.ts`).
      ...(withCheck ? { runHoldsOutsideText } : {}),
    };
  }

  /** Read through the registry, which marks from what the answer says. */
  async function read(id: string, input: object, reader: string) {
    const registry = composeRegistry([taskViewDomain], {
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    });
    await registry.invoke(id, input, {
      identity: ANA,
      sessionId: reader,
      mcpServer: 'in-session',
      retryChannel: 'mcp-argument',
    });
    return held(reader);
  }

  it('mark every read when no run check was handed in', async () => {
    setTaskViewReader(readerOf([await cleanRun()], false));
    const reader = fresh('reader');
    await ranAtFull(reader);
    expect(await read('tasks.view_runs', {}, reader)).toBe(true);
  });

  it('leave a reader unmarked after reading only clean runs', async () => {
    const runs = [await cleanRun(), await cleanRun()];
    setTaskViewReader(readerOf(runs));
    const reader = fresh('reader');
    await ranAtFull(reader);
    expect(await read('tasks.view_runs', {}, reader)).toBe(false);
    expect(await read('tasks.view_run', { id: runs[0]!.id }, reader)).toBe(false);
  });

  it('mark a reader that read a marked run', async () => {
    const runs = [await cleanRun(), await markedRun()];
    setTaskViewReader(readerOf(runs));
    const reader = fresh('reader');
    await ranAtFull(reader);
    expect(await read('tasks.view_runs', {}, reader)).toBe(true);
    const one = fresh('reader');
    await ranAtFull(one);
    expect(await read('tasks.view_run', { id: runs[1]!.id }, one)).toBe(true);
  });

  it.each([
    ['no stored hold', () => runIn(fresh('never-ran'))],
    ['no chat', () => runIn(null)],
  ])('mark a reader that read a run with %s', async (_label, make) => {
    const run = make();
    setTaskViewReader(readerOf([run]));
    const reader = fresh('reader');
    await ranAtFull(reader);
    expect(await read('tasks.view_run', { id: run.id }, reader)).toBe(true);
  });
});

describe('tasks_get_run_history', () => {
  async function history(runs: TaskRun[], reader: string) {
    const deps = {
      taskStore: { listRuns: () => runs, getTask: () => ({ id: 's-global', agentId: null }) },
      tasksReach: createTaskToolReach(),
      defaultCwd: '/tmp/test',
      dorkHome: '/tmp/test-dork-home',
    } as unknown as AgentToolDeps;
    const live = {
      eventQueue: [],
      cwd: ANA_HOME,
      sdkSessionId: reader,
      permissionMode: 'bypassPermissions',
    };
    const server = composeDorkOsToolServer(deps, live);
    const tool = (
      server.instance as unknown as {
        _registeredTools: Record<string, { handler: (a: unknown, e: unknown) => Promise<unknown> }>;
      }
    )._registeredTools.tasks_get_run_history!;
    await tool.handler({ schedule_id: 's-global' }, {});
    return held(reader);
  }

  it('leaves a reader unmarked after reading only clean runs', async () => {
    const reader = fresh('reader');
    await ranAtFull(reader);
    expect(await history([await cleanRun()], reader)).toBe(false);
  });

  it('marks a reader that read a marked run, or one with no stored hold', async () => {
    const marked = fresh('reader');
    await ranAtFull(marked);
    expect(await history([await cleanRun(), await markedRun()], marked)).toBe(true);
    const unknown = fresh('reader');
    await ranAtFull(unknown);
    expect(await history([runIn(fresh('never-ran'))], unknown)).toBe(true);
  });
});

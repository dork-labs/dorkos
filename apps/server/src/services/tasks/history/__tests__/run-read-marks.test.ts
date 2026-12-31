/**
 * The run reads mark the reader only when a run they hand back may hold outside words
 * (fewer-asks §6). The boot hands in the check (`startup/records/task-run-holds.ts`, tested there);
 * here a stand-in check says which runs hold, so what is under test is that each read asks it and
 * the registry marks from the answer. With no check handed in, every read marks.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import type { Task, TaskRun } from '@dorkos/shared/schemas';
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
import { marksOf, recordTurnLevels } from '../../../core/turn-power/turn-levels.js';
import { marksHold } from '../../../core/turn-power/turn-marks.js';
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
import type { RunTimes } from '../run-read-marks.js';
import {
  addEverOutside,
  everOutsideOf,
  setEverOutsideDb,
} from '../../../core/turn-power/mark-record/ever-outside.js';
import { addWorkWords } from '../../../core/turn-power/mark-record/work-words.js';

const ANA_HOME = '/agents/ana';
const ANA = { agentPath: ANA_HOME, displayName: 'Ana', createdAt: '2026-11-17T12:00:00.000Z' };

let counter = 0;
const fresh = (name: string) => `run-read-marks-${name}-${(counter += 1)}`;
const held = (chat: string) => marksHold(marksOf(chat, ANA_HOME));

/** The stand-in check: a run holds when its chat's name says so. */
const holds = (run: RunTimes) => run.sessionId?.includes('marked') ?? true;

/** Run one turn in a chat set to Full autonomy, so its level is recorded. */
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

/** A page some writing chat once read. */
const PAGE = { kind: 'web', host: 'example.com' } as const;
/** The last reader's chat. */
let lastReader: string;

/** A reader chat whose turn ran clean. */
async function reader() {
  const chat = (lastReader = fresh('reader'));
  await ranAtFull(chat);
  return chat;
}

/** A run of a global schedule whose own turn ran in a chat called `chat`. */
function runIn(chat: string): TaskRun {
  return {
    id: fresh('run'),
    scheduleId: 's-global',
    status: 'completed',
    startedAt: '2026-11-25T00:00:00.000Z',
    finishedAt: '2026-11-25T00:01:00.000Z',
    durationMs: 60_000,
    outputSummary: 'Watered the garden.',
    error: null,
    sessionId: fresh(chat),
    trigger: 'scheduled',
  } as TaskRun;
}

beforeEach(() => {
  registerEveryFolderAsHome();
  resetChosenTurns();
  resetLiveOutsiderTurns();
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  setEverOutsideDb(createTestDb());
  initCapabilityTierGate({ approvals: new ApprovalService(createTestDb()) });
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => undefined,
  });
});

afterEach(() => {
  resetCapabilityTierGate();
  resetPermissionGate();
  setEverOutsideDb(undefined);
  vi.restoreAllMocks();
  setTaskViewReader(undefined);
  resetChosenTurns();
  resetLiveOutsiderTurns();
  clearTestHomes();
});

describe('tasks.view_runs and tasks.view_run', () => {
  function readerOf(runs: TaskRun[], withCheck = true): TaskViewReader {
    return {
      listTasks: async () => [{ id: 's-global' } as Task],
      connectorReads: async () => null,
      scheduleOwners: () => new Map([['s-global', null]]),
      listRuns: () => runs,
      getRun: (id) => runs.find((run) => run.id === id) ?? null,
      agentIdOfHome: () => undefined,
      templates: async () => [],
      ...(withCheck ? { runHoldsOutsideText: holds } : {}),
    };
  }

  /** Read through the registry, which marks from what the answer says. */
  async function read(id: string, input: object) {
    const chat = await reader();
    const registry = composeRegistry([taskViewDomain], {
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    });
    await registry.invoke(id, input, {
      identity: ANA,
      sessionId: chat,
      mcpServer: 'in-session',
      retryChannel: 'mcp-argument',
    });
    return held(chat);
  }

  it('leave a reader unmarked after reading only clean runs', async () => {
    const runs = [runIn('clean'), runIn('clean')];
    setTaskViewReader(readerOf(runs));
    expect(await read('tasks.view_runs', {})).toBe(false);
    expect(await read('tasks.view_run', { id: runs[0]!.id })).toBe(false);
  });

  it('mark a reader that read a run that held outside words', async () => {
    const runs = [runIn('clean'), runIn('marked')];
    setTaskViewReader(readerOf(runs));
    expect(await read('tasks.view_runs', {})).toBe(true);
    expect(await read('tasks.view_run', { id: runs[1]!.id })).toBe(true);
  });

  it.each(['tasks.view_runs', 'tasks.view_run'])(
    '%s adds a clean run’s chat record to the reader’s, and marks nothing',
    async (id) => {
      const run = runIn('clean');
      addEverOutside(run.sessionId!, [PAGE]);
      setTaskViewReader(readerOf([run]));
      expect(await read(id, id === 'tasks.view_run' ? { id: run.id } : {})).toBe(false);
      expect(everOutsideOf(lastReader)).toEqual([PAGE]);
    }
  );

  it('tasks.view_list adds what each schedule’s writer had on its record', async () => {
    addWorkWords('schedule', 's-global', [PAGE]);
    setTaskViewReader(readerOf([]));
    expect(await read('tasks.view_list', {})).toBe(false);
    expect(everOutsideOf(lastReader)).toEqual([PAGE]);
  });

  it('mark every read when no run check was handed in', async () => {
    setTaskViewReader(readerOf([runIn('clean')], false));
    expect(await read('tasks.view_runs', {})).toBe(true);
  });
});

describe('tasks_get_run_history', () => {
  const history = (runs: TaskRun[]) =>
    calls('tasks_get_run_history', { schedule_id: 's-global' }, runs);

  /** Call a schedule tool from a chat of its own; whether it marked that chat. */
  async function calls(name: string, input: object, runs: TaskRun[]) {
    const chat = await reader();
    const deps = {
      taskStore: {
        listRuns: () => runs,
        runHistory: () => () => ({ lastRunAt: null }),
        getTasks: () => [{ id: 's-global', agentId: null, enabled: true, status: 'active' }],
        getTask: () => ({ id: 's-global', agentId: null }),
      },
      tasksReach: { ...createTaskToolReach(), runHoldsOutsideText: holds },
      defaultCwd: '/tmp/test',
      dorkHome: '/tmp/test-dork-home',
    } as unknown as AgentToolDeps;
    const live = {
      eventQueue: [],
      cwd: ANA_HOME,
      sdkSessionId: chat,
      permissionMode: 'bypassPermissions',
    };
    const server = composeDorkOsToolServer(deps, live);
    const tool = (
      server.instance as unknown as {
        _registeredTools: Record<string, { handler: (a: unknown, e: unknown) => Promise<unknown> }>;
      }
    )._registeredTools[name]!;
    await tool.handler(input, {});
    return held(chat);
  }

  it('leaves a reader unmarked after reading only clean runs', async () => {
    expect(await history([runIn('clean')])).toBe(false);
  });

  it('marks a reader that read a run that held outside words', async () => {
    expect(await history([runIn('clean'), runIn('marked')])).toBe(true);
  });

  it('adds a clean run’s chat record to the reader’s, and marks nothing', async () => {
    const run = runIn('clean');
    addEverOutside(run.sessionId!, [PAGE]);
    expect(await history([run])).toBe(false);
    expect(everOutsideOf(lastReader)).toEqual([PAGE]);
  });

  it('tasks_list adds what each schedule’s writer had on its record', async () => {
    addWorkWords('schedule', 's-global', [PAGE]);
    expect(await calls('tasks_list', {}, [])).toBe(false);
    expect(everOutsideOf(lastReader)).toEqual([PAGE]);
  });
});

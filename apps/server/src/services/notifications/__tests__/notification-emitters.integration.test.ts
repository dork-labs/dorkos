import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { Db } from '@dorkos/db';
import { TaskStore, type CreateTaskStoreInput } from '../../tasks/task-store.js';
import { SessionStateProjector } from '../../session/session-state-projector.js';
import { setAgentPathLookup, resetAgentPathLookup } from '../../mesh/agent-path-lookup.js';
import { eventFanOut } from '../../core/event-fan-out.js';
import { NotificationStore } from '../notification-store.js';
import { NotificationService, setNotificationService } from '../notification-service.js';
import { notifyRunCompleted } from '../emitters/run-completed.js';
import { watchAskResolution } from '../emitters/ask-resolution.js';
import { watchRunLifecycle, type StoredLimit } from '../emitters/run-lifecycle.js';
import { createRunRecord, setQuietTurn, type RunRecord, type TurnRun } from '../../runs/index.js';
import { createRunTurnLevels } from '../../runs/turn-levels/run-turn-levels.js';
import { createRunFactsSink } from '../../runs/run-facts-sink.js';
import { createChatRekey } from '../../conversations/chat-origin/chat-rekey.js';
import type { TurnMarks } from '../../core/turn-power/turn-marks.js';
import { setTurnFactsSink, type DispatcherRunFeed } from '../../session/turn-port/facts.js';
import { acceptRun } from '../../session/message-dispatcher/run-feed.js';
import { logger } from '../../../lib/logger.js';
import type { TurnOrigin } from '@dorkos/shared/turn-port';
import { EventWakes } from '../../heartbeats/event-wakes.js';
import { systemClock } from '../../heartbeats/beat-scheduler.js';
import { createRelayNotifyUserHandler } from '../../relay/agent-tools/relay-message-tools.js';
import { createRelayToolReach } from '../../../startup/agent-tool-reach/relay-tool-reach.js';
import { setNotifyTurnMarks } from '../../relay/notify-target.js';
import {
  clearTestHomes,
  registerEveryFolderAsHome,
} from '../../core/agent-identity/__tests__/agent-home-fixture.js';

// Every scratch folder counts as a registered home here, so this suite's
// mocked mesh decides who is an agent, as it did before homes (DOR-2355).
beforeEach(() => registerEveryFolderAsHome());
// The notes here come from a clean turn: the mark's own cases are in `notify-user-hold.test.ts`.
beforeEach(() => setNotifyTurnMarks({ marked: () => false, refused: () => {} }));
afterEach(() => clearTestHomes());

vi.mock('../../relay/relay-state.js', () => ({ isRelayEnabled: vi.fn(() => true) }));
// Which chats' running turn another chat's message started (spec spin-off-chats §6).
const chatStarted = vi.hoisted(() => new Set<string>());
vi.mock('../../conversations/chat-messages/chat-started-turns.js', () => ({
  isChatStartedTurn: (sessionId: string) => chatStarted.has(sessionId),
}));

/** One captured SSE broadcast. */
type Broadcast = [string, unknown];

let db: Db;
let service: NotificationService;
let sent: Broadcast[] = [];
let unsubscribes: Array<() => void> = [];

/** Every `notification` event announced so far. */
function announced(): Array<{ kind: string; title: string; outcome?: string; readAt?: string }> {
  return sent
    .filter(([name]) => name === 'notification')
    .map(([, data]) => (data as { notification: never }).notification);
}

/** Let the fire-and-forget microtask dispatch and the async notify settle. */
async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
}

function taskInput(name: string): CreateTaskStoreInput {
  return {
    name,
    description: 'test',
    prompt: 'test',
    agentId: 'agent-1',
    filePath: `/tmp/tasks/${name}/SKILL.md`,
  };
}

/** The Mesh agent every test's `/Users/dev/acme` session resolves to. */
const ACME_AGENT_ID = 'agent-acme';

beforeEach(() => {
  db = createTestDb();
  service = new NotificationService(new NotificationStore(db));
  setNotificationService(service);
  sent = [];
  unsubscribes = [];
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation((name, data) => {
    sent.push([name, data]);
  });
  // The one directory every lifecycle/ask test below runs a session
  // in resolves to a registered agent; every other directory (an unregistered
  // one, or none at all) genuinely does not — exercising both the stamp and
  // its honest absence through the same fake registry a real MeshCore would
  // answer through.
  setAgentPathLookup({
    getByPath: (projectPath) =>
      projectPath === '/Users/dev/acme' ? { id: ACME_AGENT_ID } : undefined,
  });
});

afterEach(() => {
  for (const off of unsubscribes) off();
  setNotificationService(null);
  resetAgentPathLookup();
  vi.restoreAllMocks();
});

describe('a finished run', () => {
  it('announces a notification and leaves a row behind', async () => {
    const store = new TaskStore(db);
    store.setOnRunTerminal((run, task) => void notifyRunCompleted(run, task));

    const task = store.createTask(taskInput('nightly'));
    const run = store.createRun(task.id, 'scheduled');
    store.updateRun(run.id, { status: 'completed', durationMs: 134_000 });
    await flush();

    expect(announced()).toHaveLength(1);
    expect(announced()[0]).toMatchObject({ kind: 'run.completed', title: 'nightly finished' });

    const listed = service.list({ limit: 25, unread: false });
    expect(listed.notifications).toHaveLength(1);
    expect(listed.notifications[0].subject).toEqual({ type: 'run', id: run.id });
    expect(listed.notifications[0].body).toBe('Done in 2m 14s.');
  });

  it('tells the operator about a run that could not use any of its tools', async () => {
    // The outcome nobody notices for themselves: the task looks like it ran,
    // and before DOR-2101 this row said "nightly finished" (DOR-2101 review —
    // the gate could be deleted with every notification test still green).
    const store = new TaskStore(db);
    store.setOnRunTerminal((r, t) => void notifyRunCompleted(r, t));

    const task = store.createTask(taskInput('mailroom'));
    const run = store.createRun(task.id, 'scheduled');
    store.updateRun(run.id, {
      status: 'needs_attention',
      error: 'Skipped Bash — nobody was there to approve it on a scheduled run.',
      refusedTools: ['Bash'],
      durationMs: 4000,
    });
    await flush();

    expect(announced()).toHaveLength(1);
    expect(announced()[0]).toMatchObject({
      kind: 'run.completed',
      title: 'mailroom had a command refused',
      subject: { type: 'task', id: task.id },
    });
    expect(service.list({ limit: 25, unread: false }).notifications[0].body).toBe(
      'Open the schedule. Change its task so it skips that command, or review its mode.'
    );
  });

  describe('one notice per failing streak (DOR-3123)', () => {
    /** The store, with the hook wired as the server wires it: streak included. */
    function wiredStore(): TaskStore {
      const store = new TaskStore(db);
      store.setOnRunTerminal(
        (r, t) => void notifyRunCompleted(r, t, store.runHistory()(r.scheduleId).health.streak)
      );
      return store;
    }

    /** Finish one run of a schedule with a status. */
    async function finish(
      store: TaskStore,
      taskId: string,
      status: 'completed' | 'needs_attention'
    ) {
      const run = store.createRun(taskId, 'scheduled');
      store.updateRun(run.id, {
        status,
        ...(status === 'needs_attention'
          ? { outcome: 'partial' as const, refusedTools: ['Bash'] }
          : { refusedTools: [] }),
        durationMs: 4000,
      });
      await flush();
      return run.id;
    }

    it('raises one notice for three failing runs, and history shows all three', async () => {
      const store = wiredStore();
      const task = store.createTask(taskInput('health-check'));
      const ids = [];
      for (let i = 0; i < 3; i++) ids.push(await finish(store, task.id, 'needs_attention'));

      const notices = announced().filter((n) => n.kind === 'run.completed');
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({ title: 'health-check had a command refused' });
      // Only the notice is spared: every run still says what happened.
      expect(ids.map((id) => store.getRun(id)!.status)).toEqual([
        'needs_attention',
        'needs_attention',
        'needs_attention',
      ]);
    });
  });

  it('stays quiet about a run the operator cancelled — they already know', async () => {
    const store = new TaskStore(db);
    store.setOnRunTerminal((r, t) => void notifyRunCompleted(r, t));

    const task = store.createTask(taskInput('long-job'));
    const run = store.createRun(task.id, 'manual');
    store.updateRun(run.id, { status: 'cancelled' });
    await flush();

    expect(announced()).toHaveLength(0);
    expect(service.list({ limit: 25, unread: false }).notifications).toHaveLength(0);
  });
});

describe('an agent that talks a lot', () => {
  /** The tool, wired so nothing external resolves — the stock-install shape. */
  function notifyUserHandler() {
    const deps = {
      relayCore: { publish: vi.fn() },
      bindingStore: { getAll: () => [] },
      bindingRouter: { getSessionsByBinding: () => [] },
      meshCore: { get: () => ({ name: 'ana', displayName: 'Ana' }) },
      relayReach: createRelayToolReach(),
      // No `notifyDm`: rooms are not wired, so there is no DM to fall back to
      // and every note reaches nothing at all.
    } as unknown as Parameters<typeof createRelayNotifyUserHandler>[0];
    return createRelayNotifyUserHandler(deps, {
      subject: 'relay.agent.ns.agent-1',
      agentId: 'agent-1',
      sessionId: () => 'chat-made-up',
    });
  }

  it('keeps every note as an inbox row: nothing caps how often an agent speaks (DOR-2739)', async () => {
    // Every one of these reaches no transport. Each is still recorded, which is
    // what the review that replaced the hourly count reads from.
    const handler = notifyUserHandler();

    const codes: string[] = [];
    for (let i = 0; i < 15; i += 1) {
      const result = await handler({ message: `note number ${i}` });
      codes.push(JSON.parse(result.content[0].text).code as string);
    }

    expect(codes.filter((c) => c === 'NO_BINDING')).toHaveLength(15);
    expect(service.list({ limit: 100, unread: false }).notifications).toHaveLength(15);
  });

  it('writes no row at all when the operator switched initiating off', async () => {
    const deps = {
      relayCore: { publish: vi.fn() },
      bindingStore: {
        getAll: () => [
          {
            id: 'b-1',
            agentId: 'agent-1',
            adapterId: 'telegram-main',
            enabled: true,
            canInitiate: false,
            chatId: 'chat-1',
          },
        ],
      },
      bindingRouter: {
        getSessionsByBinding: () => [
          { scope: 'chat' as const, chatId: 'chat-1', sessionId: 's', lastActivityAt: 10 },
        ],
      },
      adapterManager: {
        listAdapters: () => [{ config: { id: 'telegram-main', type: 'telegram' } }],
      },
      meshCore: { get: () => ({ name: 'ana', displayName: 'Ana' }) },
      relayReach: createRelayToolReach(),
    } as unknown as Parameters<typeof createRelayNotifyUserHandler>[0];
    const handler = createRelayNotifyUserHandler(deps, {
      subject: 'relay.agent.ns.agent-1',
      agentId: 'agent-1',
      sessionId: () => 'chat-made-up',
    });

    const result = await handler({ message: 'let me in' });

    expect(JSON.parse(result.content[0].text).code).toBe('INITIATE_NOT_ALLOWED');
    expect(service.list({ limit: 25, unread: false }).notifications).toHaveLength(0);
    expect(announced()).toHaveLength(0);
  });
});

describe('an ask that ends', () => {
  it('leaves a history row saying nobody answered', async () => {
    unsubscribes.push(watchAskResolution());
    const projector = new SessionStateProjector('sess-1');
    projector.cwd = '/Users/dev/acme';

    projector.ingest({
      type: 'approval_required',
      id: 'int-1',
      toolName: 'Bash',
      displayName: 'Run a shell command',
      input: 'rm -rf ./build',
      hasSuggestions: false,
    } as never);
    projector.ingest({
      type: 'interaction_resolved',
      id: 'int-1',
      resolution: 'expired',
      at: Date.now(),
    } as never);
    await flush();

    const [row] = service.list({ limit: 25, unread: false }).notifications;
    expect(row).toMatchObject({
      kind: 'ask.pending',
      outcome: 'expired',
      title: 'acme is waiting on your answer',
      body: 'Run a shell command',
      sessionId: 'sess-1',
      // The agent whose directory the session runs in — resolved from `cwd`
      // the same way `turn.completed` and `session.error` are (DOR-1408).
      agentId: ACME_AGENT_ID,
    });
    expect(row.resolvedAt).toBeDefined();
    // Nobody dealt with it, so it is genuinely news.
    expect(row.readAt).toBeUndefined();
    // The tool INPUT never travels: a title can end up on a lock screen.
    expect(JSON.stringify(row)).not.toContain('rm -rf');
  });
});

/** Run endings drive the lifecycle notices (C13 design §4): one case per row, the record real. */
describe('what a run’s ending tells the person', () => {
  const BOOT = '01BOOTLIFECYCLE00000000000';
  let record: RunRecord;
  let limits: Map<string, StoredLimit>;
  let marks: (chatId: string) => TurnMarks | undefined;
  let woken: string[];
  let hub: EventWakes;

  beforeEach(() => {
    record = createRunRecord(db, {
      epoch: BOOT,
      ownerHolds: () => true,
      handlers: { placeOf: () => ({ cwd: '/Users/dev/acme' }) },
      turnLevelAtEnd: ({ sessionId }) => {
        const ended = marks(sessionId);
        return ended && { level: { asks: 'person', reach: 'full' } as never, marks: ended };
      },
    });
    setQuietTurn((chatId) => chatStarted.has(chatId));
    limits = new Map();
    marks = () => ({});
    woken = [];
    hub = new EventWakes({
      clock: systemClock,
      localDay: () => '2026-10-12',
      beat: (agentId) => woken.push(agentId),
      agentIdAt: () => undefined,
      agentsForConnection: () => [],
      noteNewManager: () => undefined,
      refresh: () => undefined,
    });
    hub.install();
    unsubscribes.push(
      watchRunLifecycle({
        watch: (hear) => record.port.watch(hear),
        reads: {
          cwdOf: () => '/Users/dev/acme',
          limitOf: (chatId) => limits.get(chatId) ?? null,
          lastRunOf: (chatId) => record.store.listForChat(chatId).at(-1),
          frozenMarksOf: (runId) => createRunTurnLevels(record.store).of(runId)?.marks,
        },
      }),
      () => hub.uninstall(),
      () => setQuietTurn(undefined)
    );
  });

  /** A run of `chat` that reached its turn, as the computer reports it. */
  function started(chat: string, origin: TurnOrigin = { kind: 'interactive' }): TurnRun {
    const { store } = record;
    let run = store.create({ chatKey: chat, status: 'queued', openedBy: 'caller', origin });
    run = store.move(run, 'starting', store.lease());
    run = store.move(run, 'started', {
      runtime: 'claude-code',
      runtimeTurnRef: 1,
      agentId: ACME_AGENT_ID,
      startedAt: new Date(Date.now() - 1000).toISOString(),
    });
    return store.move(run, 'running');
  }

  /** The turn reached `turn_end` (`windows` times) and settled, told as the record tells it. */
  async function ended(run: TurnRun, ending: 'completed' | 'failed' | 'limited', windows = 1) {
    const { dispatcher, report } = createRunFactsSink(record.store, record.notices);
    dispatcher.turnActed(run.id);
    for (let i = 0; i < windows && ending === 'completed'; i += 1) {
      dispatcher.turnEnded(run.sessionId, { ending });
    }
    report({ kind: 'ended', runId: run.id, ending });
    await flush();
    await record.worker.runOnce();
    await flush();
  }

  const rows = (kind: string) =>
    service.list({ limit: 50, unread: false }).notifications.filter((n) => n.kind === kind);

  it('a finished run tells "finished" once, named and stamped with the run’s agent', async () => {
    await ended(started('sess-done'), 'completed');
    expect(rows('turn.completed')).toEqual([
      expect.objectContaining({ title: 'acme finished', agentId: ACME_AGENT_ID }),
    ]);
  });

  it('a run another chat or a schedule started tells nobody it finished', async () => {
    chatStarted.add('sess-chat');
    await ended(started('sess-chat'), 'completed');
    await ended(started('sess-task', { kind: 'schedule' }), 'completed');
    expect(rows('turn.completed')).toHaveLength(0);
  });

  it('a run that hit a usage limit tells account.limited, never session.error', async () => {
    limits.set('sess-limit', {
      ...{ accountId: null, window: 'five_hour', resetsAt: null },
      ...{ since: new Date().toISOString(), accountPath: null },
    });
    await ended(started('sess-limit'), 'limited');
    expect(rows('account.limited')).toHaveLength(1);
    await ended(started('sess-limit'), 'completed');
    expect(rows('session.error')).toHaveLength(0);
  });

  it('a failed run stands as an error until the chat’s next run starts, then leaves one row', async () => {
    await ended(started('sess-fail'), 'failed');
    expect(rows('session.error')).toHaveLength(0);
    started('sess-fail');
    await flush();
    expect(rows('session.error')).toEqual([expect.objectContaining({ outcome: 'cleared' })]);
  });

  it('a re-key moves a standing error to the new id, and its clear is written there', async () => {
    await ended(started('sess-old'), 'failed');
    createChatRekey(db, { requiredLaunchOf: () => null, moveScheduledChats: () => undefined })(
      {
        kind: 'chat_rekeyed',
        actor: { kind: 'runtime', runtime: 'claude-code' },
        ...{ at: Date.now(), fromChatId: 'sess-old', toChatId: 'sess-new', required: false },
      },
      { local: true }
    );
    started('sess-new');
    await flush();
    expect(rows('session.error')).toEqual([expect.objectContaining({ sessionId: 'sess-new' })]);
  });

  it('a failed run wakes its agent only when its own frozen marks are none (M6, DOR-3036)', async () => {
    marks = (chatId) =>
      chatId === 'sess-marked' ? { outsider: true } : chatId === 'sess-unreadable' ? undefined : {};
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await ended(started('sess-marked'), 'failed');
    await ended(started('sess-unreadable'), 'failed');
    vi.advanceTimersByTime(60_000);
    expect(woken).toEqual([]);
    await ended(started('sess-own'), 'failed');
    vi.advanceTimersByTime(60_000);
    vi.useRealTimers();
    expect(woken).toEqual([ACME_AGENT_ID]);
  });

  it('a turn with no run (a compact, agent-asked or typed) tells nobody: runless kinds 1 and 2', async () => {
    const projector = new SessionStateProjector('sess-compact');
    projector.cwd = '/Users/dev/acme';
    projector.ingest({ type: 'turn_start' } as never);
    projector.ingest({ type: 'turn_end' } as never);
    await flush();
    await record.worker.runOnce();
    expect(rows('turn.completed')).toHaveLength(0);
  });

  it('a run whose runtime reopened its window tells "finished" exactly once: runless kind 3', async () => {
    await ended(started('sess-reopened'), 'completed', 2);
    expect(rows('turn.completed')).toHaveLength(1);
  });

  it('a turn whose run the record refused tells nobody and logs one line: runless kind 5', async () => {
    const warn = vi.spyOn(logger, 'warn');
    setTurnFactsSink({
      report: () => undefined,
      dispatcher: {
        accept: () => {
          throw new Error('refused');
        },
      } as unknown as DispatcherRunFeed,
    });
    try {
      expect(
        acceptRun({ sessionId: 'sess-refused', turn: {} } as never, undefined)
      ).toBeUndefined();
    } finally {
      setTurnFactsSink(undefined);
    }
    expect(warn.mock.calls.filter(([line]) => String(line).includes('no run record'))).toHaveLength(
      1
    );
    expect(rows('turn.completed')).toHaveLength(0);
  });
});

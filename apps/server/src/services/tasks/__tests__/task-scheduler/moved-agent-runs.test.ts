/**
 * A schedule's runs once its agent moves to another computer (spec
 * `space-computer-contract` §9; step W20): the chat a run takes, what is saved
 * of a chat whose first turn runs there, and what the run says. The real
 * scheduler and store over a real database; only the turn is made up.
 */
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sessionBirthAllocations, sessionMetadata, type Db } from '@dorkos/db';
import { strictestTrustModeId } from '@dorkos/shared/permission-semantics';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import { CanonicalConnectorRuntimeAuthorityResolver } from '../../../connectors/principal/runtime-authority-resolver.js';
import { registerClaudeCodeFacts } from '../../../../startup/register-claude-code-facts.js';
import { firstStarts } from '../../../../startup/computers/moved-chats/first-start.js';
import { runChatsElsewhere } from '../../../../startup/computers/moved-chats/run-chats-elsewhere.js';
import { useRealComputerReads } from '../../../runs/__tests__/computer-reads.fixture.js';
import { createRunRecord } from '../../../runs/index.js';
import { ChatComputerBindings } from '../../../runs/remote-runs/chat-bindings.js';
import { RemoteChatQueue } from '../../../runs/remote-runs/remote-chat-queue.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { portTaskTurns } from '../../execution/task-turns.js';
import { bindRunSession } from '../../session/record-run-session.js';
import { resolveRunSession } from '../../session/sticky-session.js';
import type { TaskStore } from '../../task-store.js';
import { TaskSchedulerService } from '../../task-scheduler-service.js';
import { turnsOn } from '../support/runtime-task-turns.js';
import {
  DEFAULT_CONFIG,
  HOLDS_EVERYTHING,
  freshHarness,
  meshAt,
  relayStub,
  runtimeHarness,
  taskInput,
  writeAgentHome,
  type RuntimeHarness,
} from './task-scheduler.fixtures.js';

useRealComputerReads();
// What startup registers: without it every folder is refused (DOR-4928).
registerClaudeCodeFacts();

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const GARAGE = '01KJXYKJYW4N8QGQ5W4GB6YH01';
const RENTED = '01KJXYKJYW4N8QGQ5W4GB6YH02';

/** The agent's home on this computer. */
let home: string;
let db: Db;
let store: TaskStore;
let runtimes: RuntimeHarness;
let service: TaskSchedulerService;
/** Where the agent runs now: another computer's id, or `null` for this one. */
let computer: string | null;

const rowOf = (sessionId: string | null) =>
  db
    .select()
    .from(sessionMetadata)
    .where(eq(sessionMetadata.sessionId, sessionId ?? ''))
    .get();
/** What a run on Claude Code resolved to. */
const EXECUTION = { runtimeType: 'claude-code', capabilities: undefined, settings: {} };
const CLAUDE_AT_HOME = () => ({ runtimeType: 'claude-code', agentPath: home });
/** A chat of its own on another computer. */
const freshElsewhere = () => ({
  sessionId: randomUUID(),
  hasStarted: false,
  elsewhere: true as const,
});
/** As in the hand-over, a later run uses the binding and skips the first write. */
function startedOn(sessionId: string | null, host: string) {
  if (!sessionId) throw new Error('Expected a remote chat');
  const bindings = new ChatComputerBindings(db);
  const runtime = `remote:${host}:claude-code`;
  const target = { hostId: `dork:host:${host}`, agentId: AGENT, runtimeType: 'claude-code' };
  const bound = bindings.get(sessionId);
  if (bound) {
    expect(bound).toMatchObject(target);
    expect(rowOf(sessionId)?.runtime).toBe(runtime);
    return;
  }
  db.transaction(() => {
    const starts = firstStarts(db, { agents: () => undefined, taskRunOf: () => undefined });
    expect(
      starts.saveFirstStart({
        request: {
          sessionId,
          agentId: AGENT,
          runId: '01KJXYKJYW4N8QGQ5W4GB6YA05',
          attempt: 1,
          origin: { kind: 'schedule' },
          wireOrigin: 'task',
          tier: 'owner',
          content: 'Daily notes',
        },
        runtime,
        agent: { agentId: AGENT, path: home, onChat: true },
      })
    ).toBe(true);
    bindings.bind({ sessionId, ...target, boundAt: new Date().toISOString() });
  });
}
const makeTask = (over: Partial<Parameters<typeof taskInput>[0]> = {}) =>
  store.createTask(
    taskInput({
      name: 'Daily notes',
      sticky: true,
      agentId: AGENT,
      runtime: 'claude-code',
      ...over,
    })
  );

beforeEach(async () => {
  ({ db, store } = await freshHarness());
  runtimes = runtimeHarness(store);
  const claude = new FakeAgentRuntime('claude-code');
  claude.getCapabilities.mockReturnValue(CLAUDE_CODE_CAPABILITIES);
  runtimeRegistry.register(claude);
  home = await writeAgentHome({ mode: 'home' });
  computer = null;
  store.runSessions.elsewhere = { ...runChatsElsewhere, computerOf: () => computer };
  const held = runtimes.runtimesWith(['claude-code', 'codex']);
  service = new TaskSchedulerService({
    store,
    runtimes: held,
    turns: turnsOn(held),
    config: { ...DEFAULT_CONFIG },
    meshCore: meshAt(home),
    relay: relayStub() as never,
    relayHoldsRuntime: HOLDS_EVERYTHING,
  });
});

describe('the chat of a run whose agent runs on another computer', () => {
  it('is saved with its origin and agent and no runtime, then keeps the one it starts on', async () => {
    computer = GARAGE;
    const run = await runtimes.runToCompletion(service, makeTask().id);
    expect(run.status).toBe('completed');
    expect(rowOf(run.sessionId)).toMatchObject({
      runtime: null,
      launchOrigin: 'schedule',
      agentPath: home,
      permissionMode: null,
    });
    expect(db.select().from(sessionBirthAllocations).all()).toEqual([]);

    startedOn(run.sessionId, GARAGE);
    expect(rowOf(run.sessionId)).toMatchObject({
      runtime: `remote:${GARAGE}:claude-code`,
      launchOrigin: 'schedule',
      agentPath: home,
    });
  });

  it('gets no connected apps by this computer’s runtime, before or after its first turn', async () => {
    computer = GARAGE;
    const run = await runtimes.runToCompletion(service, makeTask().id);
    const resolver = new CanonicalConnectorRuntimeAuthorityResolver({
      sessions: runtimeRegistry,
      mesh: { getByPath: (path) => (path === home ? { id: AGENT } : undefined) },
      owner: { kind: 'local_install', installationId: 'inst-1' },
    });
    const turn = { runtime: 'claude-code', canonicalSessionId: run.sessionId!, agentPath: home };
    await expect(resolver.authorizeTurn(turn as never)).rejects.toThrow();
    startedOn(run.sessionId, GARAGE);
    await expect(resolver.authorizeTurn(turn as never)).rejects.toThrow();
  });

  it('names no agent when the changed file capped the run', () => {
    computer = GARAGE;
    const task = makeTask();
    const run = store.createRun(task.id, 'scheduled');
    store.recordRunExecution(run.id, { runtime: 'claude-code' });
    const { sessionId } = resolveRunSession(store, task, {
      runtimeType: 'claude-code',
      agentPath: home,
    });
    const birth = store.runSessions.reserveFreshSession(run.id, task.id, 'claude-code', sessionId);
    store.runSessions.recordElsewhere(sessionId, undefined, birth);
    startedOn(sessionId, GARAGE);
    expect(rowOf(sessionId)).toMatchObject({ agentPath: null, launchOrigin: 'schedule' });
    expect(resolveRunSession(store, task, { runtimeType: 'claude-code', agentPath: home })).toEqual(
      expect.objectContaining({ hasStarted: false })
    );
  });

  it('is saved as before when the agent runs here', async () => {
    const run = await runtimes.runToCompletion(service, makeTask().id);
    expect(rowOf(run.sessionId)).toMatchObject({
      runtime: 'claude-code',
      launchOrigin: 'schedule',
      agentPath: home,
    });
    expect(run.startedOver).toBeUndefined();
  });

  it('starts nothing when where the agent runs can’t be read, and the run says so', async () => {
    store.runSessions.elsewhere.computerOf = () => {
      throw new Error('The placement could not be read.');
    };
    for (const runtime of ['claude-code', 'codex']) {
      const task = makeTask({ name: `Notes on ${runtime}`, runtime });
      const run = await runtimes.runToCompletion(service, task.id);
      expect(run).toMatchObject({ status: 'failed', sessionId: null });
      expect(run.error).toMatch(/^This run didn’t start/);
    }
    expect(db.select().from(sessionMetadata).all()).toEqual([]);
  });
});

describe('a schedule that remembers its last run', () => {
  /** One run, started where the agent is now. */
  async function runs(taskId: string) {
    const run = await runtimes.runToCompletion(service, taskId);
    if (computer) startedOn(run.sessionId, computer);
    return run;
  }

  it('starts over once on every move, away, on and home, says so, and goes on from there', async () => {
    const task = makeTask();
    const seen: { chat: string | null; startedOver: boolean }[] = [];
    for (const place of [null, null, GARAGE, GARAGE, RENTED, null, null]) {
      computer = place;
      const { sessionId, startedOver = false } = await runs(task.id);
      seen.push({ chat: sessionId, startedOver });
    }
    const order = [...new Set(seen.map(({ chat }) => chat))];
    expect(seen.map(({ chat }) => order.indexOf(chat) + 1)).toEqual([1, 1, 2, 2, 3, 4, 4]);
    expect(seen.map(({ startedOver }) => startedOver)).toEqual([
      false,
      false,
      true,
      false,
      true,
      true,
      false,
    ]);
  });

  it('starts marked in the new chat and again in the same one, when a marked turn wrote it', async () => {
    const task = makeTask();
    store.approvals.recordCrossAgentWriter(task.id, {
      agentPath: '/agents/pip',
      sessionId: 'pips-chat',
      marks: { outsider: true },
    });
    computer = GARAGE;
    const first = await runs(task.id);
    const second = await runs(task.id);
    expect(second.sessionId).toBe(first.sessionId);
    const sent = vi.mocked(runtimes.managers['claude-code']!.sendMessage).mock.calls;
    expect(sent.map(([, , opts]) => opts?.carriedMarks)).toEqual([
      { outsider: true },
      { outsider: true },
    ]);
  });

  /** A task whose last run left this chat behind, and what its next run takes. */
  function next(chat: { runtime: string | null; agentPath?: string }, runtimeType = 'claude-code') {
    const task = makeTask();
    const run = store.createRun(task.id, 'scheduled');
    store.recordRunExecution(run.id, { runtime: 'claude-code' });
    store.updateRun(run.id, { status: 'completed', sessionId: 'last-chat' });
    db.insert(sessionMetadata)
      .values({ sessionId: 'last-chat', agentPath: home, createdAt: 'x', ...chat })
      .run();
    return resolveRunSession(store, task, { runtimeType, agentPath: home });
  }

  it('goes back to the chat on the computer its agent went back to', () => {
    computer = GARAGE;
    expect(next({ runtime: `remote:${GARAGE}:claude-code` })).toEqual({
      sessionId: 'last-chat',
      hasStarted: true,
      elsewhere: true,
    });
  });

  it.each([
    ['another computer', { runtime: `remote:${RENTED}:claude-code` }],
    ['another runtime there', { runtime: `remote:${GARAGE}:codex` }],
    ['another agent', { runtime: `remote:${GARAGE}:claude-code`, agentPath: '/agents/pip' }],
    ['a name that can’t be read', { runtime: `remote:${GARAGE}:claude-code:more` }],
    ['no runtime on record', { runtime: null }],
    ['this computer', { runtime: 'claude-code' }],
  ])('takes a new chat when the last one ran on %s', (_why, chat) => {
    computer = GARAGE;
    expect(next(chat)).toMatchObject({ hasStarted: false, elsewhere: true });
  });

  it('takes a new chat when the last one ran elsewhere and the agent is home', () => {
    const run = next({ runtime: `remote:${GARAGE}:claude-code` });
    expect(run).toMatchObject({ hasStarted: false, leftChat: 'last-chat' });
    expect(run.elsewhere).toBeUndefined();
  });
});

describe('the mode a person set on the chat of a schedule that remembers', () => {
  const setMode = (sessionId: string | null, permissionMode: string) =>
    db
      .update(sessionMetadata)
      .set({ permissionMode, permissionModeByPerson: true })
      .where(eq(sessionMetadata.sessionId, sessionId!))
      .run();

  it('goes along on every move, away, on and home, and holds for each later run', async () => {
    const task = makeTask();
    const first = await runtimes.runToCompletion(service, task.id);
    setMode(first.sessionId, 'plan');
    const chats = new Set<string | null>();
    for (const place of [GARAGE, GARAGE, RENTED, null, null]) {
      computer = place;
      const { sessionId } = await runtimes.runToCompletion(service, task.id);
      if (computer) startedOn(sessionId, computer);
      chats.add(sessionId);
      expect(rowOf(sessionId)).toMatchObject({
        permissionMode: 'plan',
        permissionModeByPerson: true,
      });
    }
    expect(chats.size).toBe(3);
  });

  it('is the strictest there is when the runtime no longer has that mode', async () => {
    const task = makeTask();
    const first = await runtimes.runToCompletion(service, task.id);
    setMode(first.sessionId, 'long-gone');
    computer = GARAGE;
    const { sessionId } = await runtimes.runToCompletion(service, task.id);
    expect(rowOf(sessionId)?.permissionMode).toBe(
      strictestTrustModeId(CLAUDE_CODE_CAPABILITIES.permissionModes)
    );
  });

  it('goes along too for a run an agent asked for, which reserves no chat', async () => {
    const task = makeTask();
    const first = await runtimes.runToCompletion(service, task.id);
    setMode(first.sessionId, 'plan');
    for (const place of [GARAGE, null]) {
      computer = place;
      const run = store.createRun(task.id, 'agent');
      store.recordRunExecution(run.id, { runtime: 'claude-code' });
      const session = resolveRunSession(store, task, CLAUDE_AT_HOME());
      await bindRunSession(store, run, EXECUTION, session, home);
      if (computer) startedOn(session.sessionId, computer);
      expect(store.getRun(run.id)).toMatchObject({
        sessionId: session.sessionId,
        startedOver: true,
      });
      expect(rowOf(session.sessionId)?.permissionMode).toBe('plan');
    }
  });

  it('starts nothing when it can’t be read', async () => {
    const task = makeTask();
    const run = store.createRun(task.id, 'scheduled');
    store.recordRunExecution(run.id, { runtime: 'claude-code' });
    computer = GARAGE;
    const gone = { ...freshElsewhere(), leftChat: 'a-chat-with-no-row' };
    await expect(bindRunSession(store, run, EXECUTION, gone, home)).rejects.toThrow(
      /can’t be read/
    );
    expect(rowOf(gone.sessionId)).toBeUndefined();
  });
});

describe('an agent that moves between the run’s check and its start', () => {
  /** The write a turn's launch on this computer makes for its chat. */
  const launchesHere = (sessionId: string) =>
    runtimeRegistry.persistSessionRuntime(sessionId, 'claude-code', { kind: 'schedule' }, home);

  it('goes on in the chat it started when it came home', async () => {
    computer = GARAGE;
    const task = makeTask();
    const run = await runtimes.runToCompletion(service, task.id);
    computer = null;
    expect(await launchesHere(run.sessionId!)).toBe(true);
    expect(rowOf(run.sessionId)).toMatchObject({ runtime: 'claude-code', agentPath: home });
    expect(resolveRunSession(store, task, CLAUDE_AT_HOME())).toEqual({
      sessionId: run.sessionId,
      hasStarted: true,
    });
  });

  it('still names no agent when it came home and its changed file capped the run', async () => {
    const { sessionId } = freshElsewhere();
    store.runSessions.recordElsewhere(sessionId);
    await launchesHere(sessionId);
    expect(rowOf(sessionId)).toMatchObject({ runtime: 'claude-code', agentPath: null });
  });

  it('ends the run saying why when it left, and the next one starts over', async () => {
    const task = makeTask();
    const run = store.createRun(task.id, 'scheduled');
    store.recordRunExecution(run.id, { runtime: 'claude-code' });
    const session = resolveRunSession(store, task, CLAUDE_AT_HOME());
    await bindRunSession(store, run, EXECUTION, session, home);
    computer = GARAGE;
    const record = createRunRecord(db, {
      epoch: 'boot',
      ownerHolds: () => true,
      remote: {
        placementOf: () => ({ hostId: `dork:host:${GARAGE}`, computerId: 'c1', moving: false }),
        bindingOf: () => undefined,
        boundHere: (id: string) => rowOf(id)?.runtime === 'claude-code',
        computerOfHost: () => 'c1',
        agentOfChat: () => AGENT,
        queue: new RemoteChatQueue(db),
        untoldAnswers: { spendUnused: () => false, record: () => {} },
      } as never,
    });
    const turn = portTaskTurns(() => record.port, store).open({
      runId: run.id,
      sessionId: session.sessionId,
      agentId: AGENT,
      forAgent: home,
      cwd: home,
      prompt: 'Write the notes.',
      runtime: 'claude-code',
      permissionMode: 'default',
      settings: {},
      systemPromptAppend: '',
      attended: false,
      hasStarted: false,
    });
    const ended = turn.events[Symbol.asyncIterator]().next();
    const said = expect(ended).rejects.toThrow(/its agent moved, but its chat stays/);
    await record.worker.runOnce();
    await said;
    expect(resolveRunSession(store, task, CLAUDE_AT_HOME())).toMatchObject({
      hasStarted: false,
      leftChat: session.sessionId,
    });
  });
});

describe('what a run keeps of having started over', () => {
  it('stays beside the tools it was refused and the file that capped it', () => {
    const run = store.createRun(makeTask().id, 'scheduled');
    const cappedFile = { path: '/tasks/a/SKILL.md', from: 'none', to: null };
    store.updateRun(run.id, { startedOver: true });
    store.updateRun(run.id, { cappedAt: 'dontAsk', cappedFile });
    store.updateRun(run.id, { status: 'completed', refusedTools: ['Bash'] });
    expect(store.getRun(run.id)).toMatchObject({
      startedOver: true,
      cappedAt: 'dontAsk',
      cappedFile,
      refusedTools: ['Bash'],
    });
  });
});

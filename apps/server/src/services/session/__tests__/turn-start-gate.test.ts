/**
 * What a chat does when its turn is stopped, or cannot be saved, while the agent
 * is still getting ready (DOR-5295): through the real dispatcher, projector,
 * SQLite queue, event record and run record. Only the runtime is a double, one
 * that takes as long to get ready as the test says.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sessionMessageQueue, sessionMetadata, sql, type Db } from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import { STOPPED_BEFORE_START } from '@dorkos/shared/schemas';
import { stoppedBeforeStart } from '@dorkos/shared/dispatch-hold';
import type { StreamEvent } from '@dorkos/shared/types';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../core/agent-identity/__tests__/agent-home-fixture.js';
import { runtimeRegistry } from '../../core/runtime-registry.js';
import '../../rooms/reseat/required-launch-store.js';
import { interruptChatTurn } from '../../conversations/chat-messages/chat-message-wiring.js';
import { getRunRecord, installRunRecord, uninstallRunRecord } from '../../runs/index.js';
import { overlayClaudeCodeHistory } from '../../runtimes/claude-code/history/claude-code-history-overlays.js';
import { interruptSessionChat } from '../../../routes/session-interrupt.js';
import { dispatchMessage, resetMessageDispatcher } from '../message-dispatcher.js';
import { MessageQueueStore, setMessageQueueStore } from '../message-queue-store.js';
import { SessionEventStore } from '../session-event-store.js';
import {
  holdStagedContext,
  setStagedContextStore,
  StagedContextStore,
  takeStagedContext,
} from '../staged-context-store.js';
import { createComputerTurnPort } from '../turn-port/computer-turn-port.js';
import {
  disposeProjector,
  getOrCreateProjector,
  SessionStateProjector,
  setSessionEventStore,
} from '../session-state-projector.js';

const HOME = '/demo/agents/tides';

let db: Db;
let runtime: FakeAgentRuntime;
let sessionId: string;
/** What the agent read, in order. */
let heard: string[];
/** Lets a runtime that is getting ready go on. */
let ready: () => void;
let sending: number;

const answer = async function* (words: string): AsyncGenerator<StreamEvent> {
  heard.push(words);
  yield { type: 'text_delta', data: { text: 'High tide is at six.' } };
  yield { type: 'done', data: {} };
};

beforeEach(() => {
  db = createTestDb();
  heard = [];
  sending = 0;
  registerTestHomes([HOME]);
  setMessageQueueStore(new MessageQueueStore(db));
  setSessionEventStore(new SessionEventStore(db));
  setStagedContextStore(new StagedContextStore(db));
  // The computer side as startup wires it: a Stop asks it first.
  const computer = createComputerTurnPort({
    meshCore: () => undefined,
    roomSessionPlace: () => undefined,
  });
  installRunRecord(db, { epoch: '01BOOTEPOCHTIDE00000000000', computer: () => computer });
  // A name the usage ledger knows, so a turn it should not count would show.
  runtime = new FakeAgentRuntime('claude-code').withScenarios([answer, answer, answer, answer]);
  runtime.getInternalSessionId.mockReturnValue(undefined);
  runtime.interruptQuery.mockResolvedValue({ outcome: 'not-running', runtime: 'claude-code' });
  runtime.deliverIntoTurn.mockResolvedValue({ delivered: false, reason: 'no-open-turn' });
  const capabilities = runtime.getCapabilities();
  runtime.getCapabilities.mockReturnValue({ ...capabilities, supportsSteer: true });
  runtimeRegistry.setDb(db);
  runtimeRegistry.register(runtime);
  runtimeRegistry.setDefault(runtime.type);
  sessionId = crypto.randomUUID();
  db.insert(sessionMetadata)
    .values({
      sessionId,
      runtime: runtime.type,
      agentPath: HOME,
      createdAt: new Date().toISOString(),
    })
    .onConflictDoNothing()
    .run();
  // As Claude Code keeps it: the transcript is the runtime's own.
  getOrCreateProjector(sessionId, HOME, { persist: 'record' });
});

afterEach(() => {
  resetMessageDispatcher();
  uninstallRunRecord();
  setMessageQueueStore(undefined);
  setSessionEventStore(undefined);
  setStagedContextStore(undefined);
  disposeProjector(sessionId);
  clearTestHomes();
  vi.restoreAllMocks();
});

/** Make the next turn's runtime wait before it says it is ready. */
function slowToStart(): void {
  const gate = new Promise<void>((resolve) => (ready = resolve));
  const real = runtime.sendMessage.getMockImplementation()!;
  runtime.sendMessage.mockImplementationOnce(async function* (this: FakeAgentRuntime, ...args) {
    sending += 1;
    await gate;
    yield* real.apply(runtime, args);
  });
}

/**
 * Make the next turn's runtime say it is ready, then wait before it sends: as Claude Code does
 * while its old process closes. It asks about a Stop last, just before the words.
 */
function slowToSend(): void {
  const gate = new Promise<void>((resolve) => (ready = resolve));
  runtime.sendMessage.mockImplementationOnce(async function* (
    id: string,
    words: string,
    opts?: MessageOpts
  ) {
    const going = opts?.dispatchHold?.proceed();
    sending += 1;
    await gate;
    await going;
    if (opts?.dispatchHold?.stopAsked?.()) return yield* stoppedBeforeStart(id);
    yield* answer(words);
  });
}

/** Send a message as the person's window does. */
function say(content: string, disposition: 'queue' | 'steer' = 'queue') {
  return dispatchMessage(sent(content, disposition));
}

function sent(content: string, disposition: 'queue' | 'steer') {
  return {
    origin: { kind: 'interactive' as const },
    sessionId,
    clientId: 'person-window',
    content,
    projector: getOrCreateProjector(sessionId, HOME),
    runtime: runtimeRegistry.get(runtime.type),
    cwd: HOME,
    disposition,
  };
}

/** Start a turn and leave its agent getting ready. */
async function gettingReady(content: string): Promise<void> {
  slowToStart();
  void say(content);
  await vi.waitFor(() => expect(sending).toBe(1));
}

const lifecycle = () => getOrCreateProjector(sessionId, HOME).getStatus().lifecycle;
const events = () => getOrCreateProjector(sessionId, HOME).replayFrom(0);
const runs = () =>
  db.all<{
    status: string;
    ending: string | null;
    endedAt: string | null;
    deliveredAt: string | null;
  }>(
    sql`select status, ending, ended_at as endedAt, delivered_at as deliveredAt from turn_runs order by rowid`
  );
const usageRows = () => db.all(sql`select run_id from turn_usage`);
/** The staged notes the next message would carry, read as a restarted app reads them. */
const notesLeft = () => {
  setStagedContextStore(new StagedContextStore(db));
  return takeStagedContext(sessionId).map((note) => note.data.text);
};
const waitingRows = () =>
  db
    .select()
    .from(sessionMessageQueue)
    .where(eq(sessionMessageQueue.sessionId, sessionId))
    .all()
    .map((row) => row.content);
/** The chat as it reads after a reload, over a transcript that never got the words. */
const reloaded = () => overlayClaudeCodeHistory(sessionId, []);
/** Long enough for a turn that should not run to have run. */
const pause = () => new Promise((resolve) => setTimeout(resolve, 50));

/** Make every write of a turn's start fail, as a full disk does. */
function startsCannotBeSaved(): () => void {
  const store = getRunRecord()!.store;
  const move = store.move.bind(store);
  const failing = vi.spyOn(store, 'move').mockImplementation((run, to, patch) => {
    if (to === 'started') throw new Error('database or disk is full');
    return move(run, to, patch);
  });
  return () => failing.mockRestore();
}

const notSent = (message: string) =>
  expect.objectContaining({ type: 'error', code: 'turn_not_started', message });
const DISK_FULL = notSent(
  'This didn’t reach your agent. Try again, and check this computer’s free disk space.'
);
const NOT_SENT = notSent('This didn’t reach your agent. Try again.');

describe('Stop pressed while the agent is getting ready', () => {
  it('sends nothing, says it was stopped, and keeps the person’s words', async () => {
    await gettingReady('when is high tide?');
    expect((await interruptSessionChat(sessionId)).receipt.outcome).toBe('acked');
    ready();
    await vi.waitFor(() => expect(lifecycle()).toBe('interrupted'));

    expect(heard).toEqual([]);
    expect(reloaded()).toEqual([
      expect.objectContaining({ role: 'user', content: 'when is high tide?' }),
      expect.objectContaining({
        role: 'assistant',
        content: 'Stopped. Your agent didn’t get this message.',
      }),
    ]);
    // It is not run later, and the chat takes the next one.
    await pause();
    expect(waitingRows()).toEqual([]);
    await say('and low tide?');
    await vi.waitFor(() => expect(heard).toEqual(['and low tide?']));
  });

  it('keeps the words when the app was restarted in between', async () => {
    await gettingReady('when is high tide?');
    await interruptSessionChat(sessionId);
    ready();
    await vi.waitFor(() => expect(lifecycle()).toBe('interrupted'));
    disposeProjector(sessionId);
    expect(reloaded()[0]).toMatchObject({ role: 'user', content: 'when is high tide?' });
  });
});

describe('a Stop that lands after the agent is ready, before the words go out', () => {
  it('sends nothing, counts nothing, and keeps the person’s added context', async () => {
    holdStagedContext(sessionId, 'We sail on Sunday.', crypto.randomUUID());
    slowToSend();
    void say('when is high tide?');
    await vi.waitFor(() => expect(sending).toBe(1));
    await vi.waitFor(() => expect(lifecycle()).toBe('streaming'));
    expect((await interruptSessionChat(sessionId)).receipt.outcome).toBe('acked');
    ready();
    await vi.waitFor(() => expect(runs()[0]).toMatchObject({ status: 'ended' }));

    expect(heard).toEqual([]);
    expect(runs()).toEqual([expect.objectContaining({ ending: 'stopped', deliveredAt: null })]);
    expect(usageRows()).toEqual([]);
    expect(notesLeft()).toEqual(['We sail on Sunday.']);

    // A turn that does run is counted.
    await say('and low tide?');
    await vi.waitFor(() => expect(heard).toEqual(['and low tide?']));
    await vi.waitFor(() => expect(usageRows()).toHaveLength(1));
  });
});

describe('a turn whose start cannot be saved', () => {
  it('counts nothing and keeps the person’s added context', async () => {
    holdStagedContext(sessionId, 'We sail on Sunday.', crypto.randomUUID());
    const diskFreed = startsCannotBeSaved();
    await say('when is high tide?');
    await vi.waitFor(() => expect(runs()[0]).toMatchObject({ status: 'cancelled' }));
    diskFreed();
    expect(usageRows()).toEqual([]);
    expect(notesLeft()).toEqual(['We sail on Sunday.']);
  });

  it('sends nothing, shows the error, and takes the next message', async () => {
    const diskFreed = startsCannotBeSaved();
    await say('when is high tide?');
    await vi.waitFor(() => expect(events()).toContainEqual(DISK_FULL));
    await vi.waitFor(() => expect(lifecycle()).not.toBe('streaming'));
    expect(heard).toEqual([]);
    expect(reloaded()).toEqual([
      expect.objectContaining({ role: 'user', content: 'when is high tide?' }),
      expect.objectContaining({ role: 'assistant', parts: [DISK_FULL] }),
    ]);

    diskFreed();
    await say('and low tide?');
    await vi.waitFor(() => expect(heard).toEqual(['and low tide?']));
  });

  // Everything is written and only the commit fails: the start was rolled back with it.
  it('ends the run when the commit of its start fails', async () => {
    db.run(sql`create table tide_parent (id text primary key)`);
    db.run(
      sql`create table tide_child (p text references tide_parent(id) deferrable initially deferred)`
    );
    let commits = 0;
    db.$client.function('tide_first', () => (commits++ === 0 ? 1 : 0));
    db.run(sql`create trigger tide_full after update on turn_runs
      when new.status = 'started' and tide_first() = 1
      begin insert into tide_child values ('none'); end`);
    await say('when is high tide?');
    await vi.waitFor(() => expect(runs()[0]).toMatchObject({ endedAt: expect.any(String) }));
    expect(runs()).toEqual([expect.objectContaining({ status: 'cancelled' })]);
    expect(heard).toEqual([]);
    expect(events()).toContainEqual(NOT_SENT);

    await say('and low tide?');
    await vi.waitFor(() => expect(runs()[1]).toMatchObject({ ending: 'completed' }));
    expect(heard).toEqual(['and low tide?']);
  });

  // As a full disk does: nothing about the turn can be written, or deleted.
  it('keeps the words in the chat and does not try again when nothing can be written', async () => {
    const diskFreed = startsCannotBeSaved();
    const stuck = vi.spyOn(MessageQueueStore.prototype, 'remove').mockImplementation(() => {
      throw new Error('database or disk is full');
    });
    vi.spyOn(SessionEventStore.prototype, 'appendTurn').mockImplementation(() => {
      throw new Error('database or disk is full');
    });
    await say('when is high tide?');
    await vi.waitFor(() => expect(events()).toContainEqual(DISK_FULL));
    await vi.waitFor(() => expect(lifecycle()).not.toBe('streaming'));
    expect(reloaded()[0]).toMatchObject({ role: 'user', content: 'when is high tide?' });
    await pause();
    expect(runtime.sendMessage).toHaveBeenCalledOnce();

    diskFreed();
    stuck.mockRestore();
    await say('and low tide?');
    await vi.waitFor(() => expect(heard).toContain('and low tide?'));
    await pause();
    expect(heard).toEqual(['and low tide?']);
  });
});

describe('a turn that fails right at its start', () => {
  it('ends its run and does not blame the disk when the start was saved', async () => {
    await dispatchMessage({
      ...sent('when is high tide?', 'queue'),
      onTurnStart: () => {
        throw new Error('nobody is listening');
      },
    });
    await vi.waitFor(() => expect(events()).toContainEqual(NOT_SENT));
    await vi.waitFor(() =>
      expect(runs()).toEqual([expect.objectContaining({ status: 'ended', ending: 'refused' })])
    );
    expect(heard).toEqual([]);
  });

  it('shows the error, frees the chat, and runs what was waiting in order', async () => {
    const ingest = SessionStateProjector.prototype.ingest;
    let failed = false;
    vi.spyOn(SessionStateProjector.prototype, 'ingest').mockImplementation(function (
      this: SessionStateProjector,
      event
    ) {
      if (event.type === 'turn_start' && !failed) {
        failed = true;
        throw new Error('the chat could not be opened');
      }
      return ingest.call(this, event);
    });
    await gettingReady('one');
    void say('two');
    void say('three');
    await vi.waitFor(() => expect(waitingRows()).toEqual(expect.arrayContaining(['two', 'three'])));
    ready();
    await vi.waitFor(() => expect(heard).toEqual(['two', 'three']));
    expect(events()).toContainEqual(NOT_SENT);
    expect(reloaded()[0]).toMatchObject({ role: 'user', content: 'one' });
    await vi.waitFor(() => expect(waitingRows()).toEqual([]));
  });
});

// The same on main before DOR-5295, run against it: neither one stops a turn that is getting ready.
describe('steer and interrupt while the agent is getting ready', () => {
  it('a steer waits in line, and both messages run in order', async () => {
    await gettingReady('one');
    const steered = await say('two', 'steer');
    expect(steered).toMatchObject({ accepted: true, queued: true });
    ready();
    await vi.waitFor(() => expect(heard).toEqual(['one', 'two']));
  });

  it('an interrupt ends nothing, and both messages run in order', async () => {
    await gettingReady('one');
    await say('two');
    expect(await interruptChatTurn(sessionId)).toBe(false);
    ready();
    await vi.waitFor(() => expect(heard).toEqual(['one', 'two']));
  });
});

it('writes a stopped turn’s run as stopped', async () => {
  await gettingReady('when is high tide?');
  await interruptSessionChat(sessionId);
  ready();
  await vi.waitFor(() => expect(lifecycle()).toBe('interrupted'));
  await vi.waitFor(() => expect(runs()[0]).toMatchObject({ status: 'ended' }));
  expect(runs()[0]).toMatchObject({ ending: 'stopped' });
});

it('shows a stopped room post as its author’s after a reload', () => {
  const roomMessage = { roomId: 'harbor', entryId: 'post-1' };
  const chat = getOrCreateProjector(sessionId, HOME);
  const start = { type: 'turn_start', userMessage: 'when is high tide?', roomMessage } as const;
  const end = { type: 'turn_end', terminalReason: STOPPED_BEFORE_START } as const;
  chat.ingest(start);
  chat.ingest(end);
  expect(reloaded()[0]).toMatchObject({ content: 'when is high tide?', roomMessage });
});

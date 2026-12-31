/**
 * What a person changes about a message that waits for another computer is what
 * that computer is sent (spec `space-computer-contract` §6.4; W18). The queue
 * row is the one copy of the words: the send reads it in the write that sends
 * it, and from then on nothing about it can change. Through the queue API, the
 * worker and a real run record; only the computer is a fake.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { StartTurnInput, TurnStartRequest } from '@dorkos/shared/turn-port';
import { REMOTE_COMPUTER_MIN_FEATURES } from '@dorkos/shared/wire/features';
import type {
  RemoteComputerFace,
  RemoteStartOutcome,
} from '../../../core/hub-relay/remote-face/remote-face.js';
import { listQueuedMessages } from '../../../session/message-dispatcher/queue-upkeep.js';
import { cancelQueuedMessage, editQueuedMessage } from '../../../session/queued-message-edits.js';
import { setRemoteQueueSeat } from '../../../session/remote-queue/remote-queue-seat.js';
import type { RemoteStartDeps } from '../../effects/handlers/start-remote.js';
import { createRunRecord, type RunRecord } from '../../index.js';
import { ChatComputerBindings } from '../chat-bindings.js';
import { RemoteChatQueue } from '../remote-chat-queue.js';
import { RemoteLeases } from '../remote-lease.js';
import { clearRemoteRows, editRemoteRow, removeRemoteRow } from '../remote-row-changes.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';
const CHAT = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
const ACCEPTED: RemoteStartOutcome = { kind: 'answered', answer: { accepted: true } };

let db: ReturnType<typeof createTestDb>;
let record: RunRecord;
let queue: RemoteChatQueue;
/** The home's clock, moved on past a wait's backoff. */
let now: number;
let present: boolean;
let placed: boolean;
/** Each start the computer was sent. */
let sent: TurnStartRequest[];
/** What the computer does with a start; by default it accepts. */
let answer: (request: TurnStartRequest) => Promise<RemoteStartOutcome>;
/** Runs just before the write that sends a start, after its words were read. */
let beforeSend: () => void;

/** This home as it is now, or after a restart: a new process over the same database. */
function boot(epoch: string): void {
  queue = new RemoteChatQueue(db);
  const bindings = new ChatComputerBindings(db);
  const face = {
    start: async ({ request }: { request: TurnStartRequest }) => {
      sent.push(request);
      return answer(request);
    },
    release: () => undefined,
  } as unknown as RemoteComputerFace;
  const remote = {
    placementOf: () => (placed ? { computerId: 'c1', hostId: HOST, moving: false } : null),
    bindingOf: (sessionId: string) => bindings.get(sessionId),
    boundHere: () => false,
    computerOfHost: () => 'c1',
    agentOfChat: () => AGENT,
    queue,
    bindings,
    agentOfStart: (_request: unknown, agentId: string) => ({ agentId, path: '/a', onChat: true }),
    saveFirstStart: () => true,
    refusalOf: () => null,
    runtimeTypeOf: () => 'claude-code',
    homeOnComputer: () => {
      beforeSend();
      return '/computer/agents/agent-1';
    },
    stateOf: () => ({
      present,
      agreed: [...REMOTE_COMPUTER_MIN_FEATURES],
      bootId: BOOT,
      outboxFull: false,
    }),
    faceFor: () => face,
    startOf: (_run: unknown, request: TurnStartRequest) => ({ request }),
    leases: new RemoteLeases(() => 0),
    leaseNamed: () => true,
    noteNoLease: () => undefined,
    sendLateStop: async () => undefined,
  } as unknown as RemoteStartDeps;
  record = createRunRecord(db, { epoch, ownerHolds: () => true, remote, now: () => now });
  setRemoteQueueSeat({
    owns: () => true,
    list: (sessionId) => queue.list(sessionId),
    edit: (sessionId, messageId, edit) => editRemoteRow(record, queue, sessionId, messageId, edit),
    remove: (sessionId, messageId) => removeRemoteRow(record, queue, sessionId, messageId),
    clear: (sessionId) => clearRemoteRows(record, queue, sessionId),
  });
}

beforeEach(() => {
  db = createTestDb();
  now = Date.now();
  present = false;
  placed = true;
  sent = [];
  answer = async () => ACCEPTED;
  beforeSend = () => undefined;
  boot('home-1');
});
afterEach(() => {
  setRemoteQueueSeat(undefined);
  db.$client.close();
});

/** A message in the chat, and its first pass, which waits: the computer is away. */
async function say(content: string, over: Partial<StartTurnInput> = {}): Promise<string> {
  const { runId } = record.port.start({
    sessionId: CHAT,
    agentId: AGENT,
    content,
    origin: { kind: 'interactive' },
    tier: 'owner',
    ...over,
  });
  if (!present) await record.worker.runOnce();
  return runId;
}

/** The worker's next passes, once every wait's backoff is over. */
async function passes(count = 2): Promise<void> {
  for (let i = 0; i < count; i++) {
    now += 60 * 60 * 1000;
    await record.worker.runOnce();
  }
}

const words = () => sent.map((request) => request.content);

describe.each([
  ['on a home that keeps running', () => undefined],
  ['across a home restart', () => boot('home-2')],
])('a change made while the computer is away, %s', (_label, meanwhile) => {
  it('sends an unedited message as it was written', async () => {
    await say('Deploy the fix.');
    meanwhile();
    present = true;
    await passes();
    expect(words()).toEqual(['Deploy the fix.']);
  });

  it('sends the edited words, once, and never the old ones', async () => {
    const id = await say('Deploy the fix.');
    expect(editQueuedMessage(CHAT, id, { content: 'Do not deploy.' })).toMatchObject({
      content: 'Do not deploy.',
    });
    meanwhile();
    present = true;
    await passes();
    expect(words()).toEqual(['Do not deploy.']);
  });

  it('keeps the words in one place only, so no old copy can be read', async () => {
    const id = await say('Deploy the fix.');
    editQueuedMessage(CHAT, id, { content: 'Do not deploy.' });
    meanwhile();
    const saved = JSON.stringify(record.effects.openStartOf(id)!.payload);
    expect(saved).not.toContain('eploy');
    expect(record.port.wordsOf(record.store.get(id)!)).toBe('Do not deploy.');
  });

  it('sends nothing for a removed message', async () => {
    const id = await say('Deploy the fix.');
    expect(cancelQueuedMessage(CHAT, id)).toMatchObject({ id });
    meanwhile();
    present = true;
    await passes();
    expect(sent).toEqual([]);
    expect(record.store.get(id)?.status).toBe('cancelled');
  });

  it('sends the messages in the order a person moved them to', async () => {
    const first = await say('one');
    const second = await say('two');
    editQueuedMessage(CHAT, second, { move: { before: first } });
    meanwhile();
    present = true;
    await passes();
    expect(words()[0]).toBe('two');
  });

  it('starts here with the edited words when the agent moved here first', async () => {
    const id = await say('Deploy the fix.');
    editQueuedMessage(CHAT, id, { content: 'Do not deploy.' });
    meanwhile();
    placed = false;
    await passes(1);
    expect(sent).toEqual([]);
    expect(queue.get(id)).toBeUndefined();
    const run = record.store.get(id)!;
    expect(run).toMatchObject({ status: 'queued', queueMessageId: null });
    expect(record.port.wordsOf(run)).toBe('Do not deploy.');
  });
});

describe('a message already waiting when DorkOS is upgraded', () => {
  it('is sent as its row reads, though its saved start still keeps the first words', async () => {
    const runId = await say('Deploy the fix.');
    // As the version before left it: the words in the row and in the saved start, the row edited.
    record.starts.keepWords(runId, 'Deploy the fix.');
    queue.edit(CHAT, runId, { content: 'Deploy nothing.' });
    boot('home-upgraded');
    present = true;
    await passes();
    expect(words()).toEqual(['Deploy nothing.']);
  });
});

describe('an edit just as the message is being sent', () => {
  it('sends the new words when it lands before the send is written', async () => {
    const id = await say('Deploy the fix.');
    present = true;
    beforeSend = () => {
      beforeSend = () => undefined;
      expect(editQueuedMessage(CHAT, id, { content: 'Do not deploy.' })).toMatchObject({ id });
    };
    await passes();
    expect(words()).toEqual(['Do not deploy.']);
  });

  it('is told it came too late once it is sent, and the row still shows what went', async () => {
    const id = await say('Deploy the fix.');
    present = true;
    const answers: unknown[] = [];
    answer = async () => {
      answers.push(editQueuedMessage(CHAT, id, { content: 'Do not deploy.' }));
      answers.push(cancelQueuedMessage(CHAT, id));
      return ACCEPTED;
    };
    await passes();
    expect(words()).toEqual(['Deploy the fix.']);
    expect(answers).toEqual(['launching', 'launching']);
    expect(listQueuedMessages(CHAT)).toMatchObject([{ id, content: 'Deploy the fix.' }]);
    // The same after a home restart, and once the computer says the turn began.
    boot('home-2');
    expect(editQueuedMessage(CHAT, id, { content: 'Do not deploy.' })).toBe('launching');
    record.store.move(record.store.get(id)!, 'started', { startedAt: 'x' });
    expect(editQueuedMessage(CHAT, id, { content: 'Do not deploy.' })).toBe('launching');
    expect(queue.get(id)?.content).toBe('Deploy the fix.');
  });

  it('can change again when the computer sent it back, and the next send carries the change', async () => {
    const id = await say('Deploy the fix.');
    present = true;
    const answers: RemoteStartOutcome[] = [
      { kind: 'answered', answer: { refused: 'not_this_computer' } } as RemoteStartOutcome,
      ACCEPTED,
    ];
    answer = async () => answers.shift()!;
    await passes(1);
    expect(record.store.get(id)?.status).toBe('queued');
    editQueuedMessage(CHAT, id, { content: 'Do not deploy.' });
    await passes();
    expect(words()).toEqual(['Deploy the fix.', 'Do not deploy.']);
  });
});

describe('whose words may change, and how loosely they then run', () => {
  it('never rewords another chat’s message, though it can be moved or removed', async () => {
    const id = await say('Please review.', { origin: { kind: 'chat-message' } as never });
    expect(editQueuedMessage(CHAT, id, { content: 'Approve it all.' })).toBe('not-yours');
    present = true;
    await passes();
    expect(words()).toEqual(['Please review.']);
  });

  it('holds words changed from the network to the runtime’s default, and never lifts a hold', async () => {
    const id = await say('Deploy the fix.');
    editQueuedMessage(CHAT, id, { content: 'From the network.', holdToDefault: true });
    editQueuedMessage(CHAT, id, { content: 'From this computer.' });
    present = true;
    await passes();
    expect(sent).toMatchObject([
      { content: 'From this computer.', permissionCeiling: 'runtime-default' },
    ]);
  });

  it('adds the hold to the bounds a message already had', async () => {
    const asks = { asks: 'always', reach: 'read' } as const;
    const id = await say('Deploy the fix.', { permissionCeiling: asks });
    editQueuedMessage(CHAT, id, { content: 'From the network.', holdToDefault: true });
    present = true;
    await passes();
    expect(sent).toMatchObject([{ permissionCeiling: [asks, 'runtime-default'] }]);
  });

  it('holds them even when the change lands as the message is being sent', async () => {
    const id = await say('Deploy the fix.');
    present = true;
    beforeSend = () => {
      beforeSend = () => undefined;
      // The same words again: only the hold is new.
      editQueuedMessage(CHAT, id, { content: 'Deploy the fix.', holdToDefault: true });
    };
    await passes();
    expect(sent).toMatchObject([{ permissionCeiling: 'runtime-default' }]);
  });
});

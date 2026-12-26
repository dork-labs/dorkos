/**
 * Admission's `continue` (DOR-5190), through the real run record, outbox and
 * `start_turn` handler: an agent's run whose chat is on an account that is out
 * goes on in a new chat the computer makes, with the old chat's summary as its
 * seed, and starts there on the account the rule picked. The computer face is a
 * double that answers the account facts and makes the new chat with its link,
 * as `continueOnAccount` does; the link store is the real one on the same
 * database, so the seed moves into the run once.
 *
 * The architect's conditions, each a row: only a run that has not started
 * moves; the move and everything keyed by the run's chat go in one
 * transaction, and both chats' watchers hear it; the new chat is saved once (the
 * run's own chat, with the link written before it), so a restart neither moves
 * the run again nor makes a second chat.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { Db } from '@dorkos/db';
import {
  MOVED_CHAT_MAX_HOPS,
  type AccountFact,
  type FollowChatAnswer,
  type TurnAccountFacts,
} from '@dorkos/shared/turn-account';
import {
  TURN_ORIGIN_KINDS,
  type StartTurnInput,
  type TurnOrigin,
  type TurnStartRequest,
} from '@dorkos/shared/turn-port';
import type { ComputerTurnPort } from '../../session/turn-port/index.js';
import { ChatLinkStore } from '../../session/fleet/chat-link-store.js';
import { continueRunInChat } from '../effects/move-waiting-run.js';
import { followMovedChat } from '../effects/handlers/follow-moved-chat.js';
import type { TurnRun } from '../run-store.js';
import { getRunRecord, installRunRecord, turnPort, uninstallRunRecord } from '../index.js';
import { ChatMessageStore } from '../../conversations/chat-messages/chat-message-store.js';
import { attachChatRuns } from '../../conversations/chat-messages/sending/direct-chat-opening.js';
import {
  CHAT_SENDABLE_ORIGINS,
  CHAT_UNATTENDED_ORIGINS,
} from '../../conversations/chat-messages/chat-target.js';
import { accountRuleDecides } from '../admission.js';
import { accountMoveIn, accountMoveInto } from '../account-move-of.js';

const EPOCH = '01BOOTEPOCHCONTINUECHAT000';
const RESET = '2026-12-01T09:00:00.000Z';
const OLD_CHAT = '7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

let db: Db;
let links: ChatLinkStore;
let facts: TurnAccountFacts;
let handed: TurnStartRequest[];
let made: number;
let refuseNew: boolean;
let followRefusal: Extract<FollowChatAnswer, { refused: unknown }> | undefined;
let raceOnContinue: boolean;
let clock: number;

function account(id: string, extra: Partial<AccountFact> = {}): AccountFact {
  return {
    id,
    label: id,
    main: false,
    room: 'ok',
    usableAgainAt: null,
    liveRuns: 0,
    subscription: true,
    ...extra,
  };
}

/** The run's chat is open on `meadow`, which is out; `orchard` has room. */
const OUT_OPEN: TurnAccountFacts = {
  ledger: true,
  chatOpen: true,
  current: account('meadow', { room: 'out', usableAgainAt: RESET }),
  others: [account('orchard')],
};

/** The new chat the double makes, and its link, as `continueOnAccount` writes them. */
function makeNewChat(fromSessionId: string): string {
  made += 1;
  const id = `5a5a5a5a-0000-4000-8000-00000000000${made}`;
  links.saveMove(
    {
      toSessionId: id,
      fromSessionId,
      why: 'account_out',
      fromRuntime: 'claude-code',
      toRuntime: 'claude-code',
      createdAt: new Date().toISOString(),
      createdBy: null,
      seed: 'SUMMARY OF THE OLD CHAT',
    },
    () => {}
  );
  return id;
}

const face: ComputerTurnPort = {
  async start(request) {
    handed.push(request);
    return { accepted: true };
  },
  withdraw: () => true,
  holds: () => false,
  removeQueued: () => false,
  stop: async () => undefined,
  stopBackgroundWork: async () => 'unsupported',
  holdsBackgroundWork: async () => false,
  // The new chat is not open: nothing has run there yet.
  accountFacts: async (question) =>
    question.sessionId === OLD_CHAT ? facts : { ...facts, chatOpen: false },
  async continueChat({ sessionId }) {
    if (refuseNew) return { refused: 'HISTORY_UNREADABLE' };
    if (raceOnContinue) {
      // Another run moved the chat on while this one asked, and its run took the seed.
      links.takeSeed(makeNewChat(sessionId), 'run-other');
      return { refused: 'ALREADY_MOVED' };
    }
    return { sessionId: links.unstartedMoveFrom(sessionId)?.toSessionId ?? makeNewChat(sessionId) };
  },
  // The moves as the real store follows them; the may-address check has rows of its own.
  followChat: async ({ sessionId }) =>
    followRefusal ?? links.followAccountMoves(sessionId, MOVED_CHAT_MAX_HOPS),
};

beforeEach(() => {
  db = createTestDb();
  links = new ChatLinkStore(db);
  facts = OUT_OPEN;
  handed = [];
  made = 0;
  refuseNew = false;
  followRefusal = undefined;
  raceOnContinue = false;
  clock = Date.parse('2026-11-30T12:00:00.000Z');
  installRunRecord(db, {
    epoch: EPOCH,
    now: () => clock,
    computer: () => face,
    takeSeed: (sessionId, runId) => links.takeSeed(sessionId, runId),
  });
});

afterEach(() => {
  uninstallRunRecord();
});

/** One worker pass, and everything it set going. */
async function pass(): Promise<void> {
  await getRunRecord()!.worker.runOnce();
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** A message one agent sends into another's open chat. */
function message(): StartTurnInput {
  return {
    sessionId: OLD_CHAT,
    content: 'Pick up where we left off.',
    origin: { kind: 'chat-message' },
    askedByRef: 'dork:chat:3c9e6a7b-1d2f-4b8a-9c0e-5f6a7b8c9d0e',
    tier: 'owner',
    runtime: 'claude-code',
    cwd: '/demo/agents/juno',
  } as StartTurnInput;
}

/** A chat message's receipt, still waiting on `runId` in the old chat. */
function saveReceipt(store: ChatMessageStore, id: string, runId: string): void {
  store.insert({
    id,
    toSessionId: OLD_CHAT,
    fromSessionId: '3c9e6a7b-1d2f-4b8a-9c0e-5f6a7b8c9d0e',
    fromAgentPath: '/demo/agents/bo',
    fromAgentId: 'agent-bo',
    fromAgentName: 'Bo',
    fromChatTitle: null,
    kind: 'message',
    text: 'Pick up where we left off.',
    summary: null,
    nonce: 'msgfollo',
    delivery: 'queue',
    status: 'queued',
    queueMessageId: runId,
    ceilingJson: '"runtime-default"',
    replyToId: null,
  });
}

describe('an agent’s run whose chat’s account is out', () => {
  it('goes on in a new chat, on the account the rule picked, with the summary as its seed', async () => {
    const { runId } = turnPort()!.start(message());
    await pass();

    const run = getRunRecord()!.store.get(runId)!;
    const link = links.linkTo(run.sessionId)!;
    expect(run.sessionId).not.toBe(OLD_CHAT);
    expect(run.accountRef).toBe('orchard');
    expect(link).toMatchObject({
      fromSessionId: OLD_CHAT,
      why: 'account_out',
      seed: null,
      seedTakenBy: runId,
    });
    expect(handed).toHaveLength(1);
    expect(handed[0]).toMatchObject({
      sessionId: run.sessionId,
      accountRef: 'orchard',
      seedContext: 'SUMMARY OF THE OLD CHAT',
    });
  });

  it('keeps the accounts it left and went on, for the two chats’ “Continued” lines', async () => {
    // Purpose: fails if the lines cannot name an account move's accounts and why.
    const { runId } = turnPort()!.start(message());
    await pass();
    const newChat = getRunRecord()!.store.get(runId)!.sessionId;
    expect(accountMoveInto(newChat, OLD_CHAT)).toEqual({
      from: 'meadow',
      to: 'orchard',
      fromLabel: 'meadow',
      toLabel: 'orchard',
      reason: 'out',
    });
    // Only the move from the chat the link names.
    expect(accountMoveInto(newChat, '9e0f1a2b-3c4d-4e5f-8a6b-7c8d9e0f1a2b')).toBeUndefined();
    expect(accountMoveInto(OLD_CHAT, OLD_CHAT)).toBeUndefined();
  });

  it('never hands on a name kept from the move that reads as an email', () => {
    // Purpose: fails if a removed account's stand-in name could show an email.
    const run = {
      endingDetail: {
        continuedFrom: {
          chat: OLD_CHAT,
          from: { id: 'meadow', label: 'juno@example.invalid' },
          to: { id: 'orchard', label: 'Orchard' },
          why: 'signed-out',
        },
      },
    } as unknown as TurnRun;
    expect(accountMoveIn({ listForChat: () => [run] }, 'chat-new', OLD_CHAT)).toMatchObject({
      fromLabel: null,
      toLabel: 'Orchard',
      reason: 'signed-out',
    });
  });

  it('tells the old chat’s watchers it left and the new chat’s that it arrived', async () => {
    const port = turnPort()!;
    const NEW_CHAT = '5a5a5a5a-0000-4000-8000-000000000001';
    const heardOld: string[] = [];
    const heardNew: string[] = [];
    port.watch((run) => heardOld.push(run.sessionId), { sessionId: OLD_CHAT });
    port.watch((run) => heardNew.push(run.sessionId), { sessionId: NEW_CHAT });
    port.start(message());
    await pass();
    // Each reads the run as it stands now: in the new chat.
    expect(heardOld).toContain(NEW_CHAT);
    expect(heardNew).toContain(NEW_CHAT);
  });

  it('is carried on now for a caller that hands its run over now, and the answer says where it went', async () => {
    const answer = await getRunRecord()!.handOver(message());

    expect(answer).toMatchObject({
      kind: 'handed',
      continued: {
        fromChat: OLD_CHAT,
        toChat: '5a5a5a5a-0000-4000-8000-000000000001',
        from: { id: 'meadow' },
        to: { id: 'orchard' },
        why: 'out',
      },
    });
    expect(handed).toHaveLength(1);
    expect(handed[0]).toMatchObject({
      sessionId: '5a5a5a5a-0000-4000-8000-000000000001',
      accountRef: 'orchard',
      seedContext: 'SUMMARY OF THE OLD CHAT',
    });
  });

  it('carries a chat on only once in one hand-over', async () => {
    // The new chat reads as out too: the run goes on there, never into a third chat.
    face.accountFacts = async () => OUT_OPEN;
    try {
      const answer = await getRunRecord()!.handOver(message());
      expect(made).toBe(1);
      expect(answer).toMatchObject({ kind: 'handed' });
    } finally {
      face.accountFacts = async (question) =>
        question.sessionId === OLD_CHAT ? facts : { ...facts, chatOpen: false };
    }
  });

  it('waits for an account when the computer makes no new chat, and stays in its chat', async () => {
    refuseNew = true;
    const { runId } = turnPort()!.start(message());
    await pass();

    expect(handed).toEqual([]);
    expect(getRunRecord()!.store.get(runId)).toMatchObject({
      sessionId: OLD_CHAT,
      status: 'queued',
      waitReason: 'account_out',
      accountRef: null,
    });
  });
});

describe('what may move (the architect’s conditions)', () => {
  const MOVE = {
    from: { id: 'meadow', label: 'meadow' },
    to: { id: 'orchard', label: 'orchard' },
    why: 'out' as const,
  };

  it('never moves a run whose launch began: it ends in its own chat, and a new run carries it on', () => {
    const record = getRunRecord()!;
    const { runId } = turnPort()!.start(message());
    record.store.move(record.store.get(runId)!, 'starting');

    const moved = continueRunInChat(
      { runs: record.store, effects: record.effects },
      runId,
      makeNewChat(OLD_CHAT),
      MOVE
    );
    expect(moved).toBeUndefined();
    expect(record.store.get(runId)).toMatchObject({ sessionId: OLD_CHAT, accountRef: null });
  });

  it('never moves a run that already has its account, so a restart never moves it again', () => {
    const record = getRunRecord()!;
    const { runId } = turnPort()!.start(message());
    record.store.annotate(runId, { accountRef: 'orchard' });

    expect(
      continueRunInChat({ runs: record.store, effects: record.effects }, runId, 'chat-x', MOVE)
    ).toBeUndefined();
    expect(record.store.get(runId)!.sessionId).toBe(OLD_CHAT);
  });

  it('moves the run and its waiting start together, and writes nothing when it is refused', () => {
    const record = getRunRecord()!;
    const { runId } = turnPort()!.start(message());
    const target = makeNewChat(OLD_CHAT);

    expect(
      continueRunInChat(
        { runs: record.store, effects: record.effects, takeSeed: (s, r) => links.takeSeed(s, r) },
        runId,
        target,
        MOVE
      )
    ).toMatchObject({ run: { sessionId: OLD_CHAT }, seedContext: 'SUMMARY OF THE OLD CHAT' });
    expect(record.store.get(runId)).toMatchObject({ sessionId: target, accountRef: 'orchard' });
    expect(record.effects.openStartOf(runId)).toMatchObject({
      sessionId: target,
      payload: expect.objectContaining({ seedContext: 'SUMMARY OF THE OLD CHAT' }),
    });
    // A second try is refused and changes nothing: the run already has its account.
    expect(
      continueRunInChat({ runs: record.store, effects: record.effects }, runId, 'chat-y', MOVE)
    ).toBeUndefined();
    expect(record.store.get(runId)!.sessionId).toBe(target);
  });
});

describe('a run sent to a chat whose work already went on elsewhere (link-forward)', () => {
  const NEW_CHAT = '5a5a5a5a-0000-4000-8000-000000000001';

  /** The first message moves the chat on: its account is out. */
  async function moveTheChatOn(): Promise<void> {
    await getRunRecord()!.handOver(message());
    expect(made).toBe(1);
  }

  it('follows the move there, takes no seed, and the old chat is never forked again', async () => {
    await moveTheChatOn();
    const { runId } = turnPort()!.start(message());
    await pass();

    expect(made).toBe(1);
    expect(getRunRecord()!.store.get(runId)).toMatchObject({
      sessionId: NEW_CHAT,
      endingDetail: expect.objectContaining({ sentTo: OLD_CHAT }),
    });
    expect(handed.every((request) => request.sessionId === NEW_CHAT)).toBe(true);
    // The summary went to the first run there; this one carries none.
    expect(handed.some((request) => request.runId === runId && request.seedContext)).toBe(false);
    expect(getRunRecord()!.effects.openStartOf(runId)?.payload).not.toHaveProperty('seedContext');
  });

  it('tells a caller that hands its run over now the chat it runs in', async () => {
    await moveTheChatOn();
    const answer = await getRunRecord()!.handOver(message());
    expect(answer).toMatchObject({ sessionId: NEW_CHAT });
    expect(made).toBe(1);
  });

  it('tells the old chat’s watchers the run left and the new chat’s that it arrived', async () => {
    await moveTheChatOn();
    const port = turnPort()!;
    const heardOld: string[] = [];
    const heardNew: string[] = [];
    const { runId } = port.start(message());
    port.watch((run) => heardOld.push(`${run.id}@${run.sessionId}`), { sessionId: OLD_CHAT });
    port.watch((run) => heardNew.push(`${run.id}@${run.sessionId}`), { sessionId: NEW_CHAT });
    await pass();
    // Only the move tells the old chat's watchers of the run as it stands in the new chat.
    expect(heardOld).toContain(`${runId}@${NEW_CHAT}`);
    expect(heardNew).toContain(`${runId}@${NEW_CHAT}`);
  });

  it('follows a move another run made while it asked for one, not waiting for the reset', async () => {
    raceOnContinue = true;
    const { runId } = turnPort()!.start(message());
    await pass();
    expect(made).toBe(1);
    raceOnContinue = false;
    // A minute on, far short of the account's reset.
    clock += 60_000;
    await pass();
    await pass();
    expect(getRunRecord()!.store.get(runId)).toMatchObject({ sessionId: NEW_CHAT });
    expect(handed.map((request) => request.runId)).toContain(runId);
    expect(made).toBe(1);
  });

  it('follows such a move at once for a caller that hands its run over now', async () => {
    raceOnContinue = true;
    const answer = await getRunRecord()!.handOver(message());
    expect(answer).toMatchObject({ kind: 'handed', sessionId: NEW_CHAT });
    expect(made).toBe(1);
  });

  it('points a chat message’s receipt at the chat its run followed the move to', async () => {
    const store = new ChatMessageStore(db);
    const detach = attachChatRuns(turnPort()!, { store, emitActivity: () => {} });
    await moveTheChatOn();
    const runId = '01M8VMYE0DF352QQNXQFGNMMM9';
    saveReceipt(store, 'msg-followed', runId);
    turnPort()!.start(message(), { runId });
    await pass();
    detach();
    // So the receiving agent's answer finds it by the chat it ran in.
    expect(store.get('msg-followed')!.toSessionId).toBe(NEW_CHAT);
  });

  it('ends a run whose chat’s moves cannot be followed, saying so, and the caller hears it', async () => {
    followRefusal = { refused: 'link_loop' };
    const { runId } = turnPort()!.start(message());
    await pass();
    expect(getRunRecord()!.store.get(runId)).toMatchObject({
      status: 'cancelled',
      endingDetail: expect.objectContaining({ cancelledBecause: 'chat_moved' }),
    });

    const answer = await getRunRecord()!.handOver(message());
    expect(answer).toMatchObject({ kind: 'refused', reason: 'chat_moved' });
    expect(handed).toEqual([]);
  });

  it('tells the sender when its waiting message’s chat went on where it cannot follow (DOR-5677)', async () => {
    const store = new ChatMessageStore(db);
    const told: string[] = [];
    const detach = attachChatRuns(turnPort()!, { store, emitActivity: (id) => told.push(id) });
    followRefusal = { refused: 'not_addressable' };
    const runId = '01M8VMYE0DF352QQNXQFGNMMM9';
    saveReceipt(store, 'msg-stranded', runId);
    turnPort()!.start(message(), { runId });
    await pass();
    detach();

    expect(store.get('msg-stranded')).toMatchObject({
      status: 'failed',
      failureReason: expect.stringContaining('it wasn’t sent'),
    });
    expect(told).toEqual(['3c9e6a7b-1d2f-4b8a-9c0e-5f6a7b8c9d0e']);
  });

  it('cannot cancel a chat message for the origin a schedule or a beat gave the new chat', () => {
    // The run that moves a chat is the new chat's first, so the new chat's origin is that run's
    // (`launchColumns`). Every origin that moves a chat and that a chat message may not write
    // into is a schedule's, a beat's or a room's, and each runs only in a chat of its own kind: a
    // schedule in one it made (a sticky task resumes its own last run's chat), a beat in its day's
    // beat chat, a room turn in its seat's chat. A chat message to such a chat is refused before
    // anything follows (`assertChatSendable`), so `not_addressable` never meets one for its origin.
    const moving = TURN_ORIGIN_KINDS.filter((kind) => accountRuleDecides({ kind } as TurnOrigin));
    const unsendable = moving.filter((kind) => !CHAT_SENDABLE_ORIGINS.has(kind));
    expect(unsendable.sort()).toEqual([...CHAT_UNATTENDED_ORIGINS, 'room'].sort());
  });

  it('never follows for a person’s own turn or a room’s, and never asks the computer', async () => {
    let asked = 0;
    const deps = {
      computer: () => ({
        ...face,
        followChat: async () => (asked++, { refused: 'link_loop' as const }),
      }),
      starts: { followTo: () => undefined, cancel: () => true },
      runs: { get: () => undefined },
    };
    for (const kind of ['interactive', 'room'] as const) {
      const run = {
        origin: { kind },
        accountRef: null,
        queueMessageId: null,
      } as unknown as TurnRun;
      expect(await followMovedChat(deps, run)).toBe('stay');
    }
    expect(asked).toBe(0);
  });
});

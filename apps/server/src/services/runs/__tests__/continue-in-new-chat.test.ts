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
import type { AccountFact, TurnAccountFacts } from '@dorkos/shared/turn-account';
import type { StartTurnInput, TurnStartRequest } from '@dorkos/shared/turn-port';
import type { ComputerTurnPort } from '../../session/turn-port/index.js';
import { ChatLinkStore } from '../../session/fleet/chat-link-store.js';
import { continueRunInChat } from '../effects/move-waiting-run.js';
import { getRunRecord, installRunRecord, turnPort, uninstallRunRecord } from '../index.js';

const EPOCH = '01BOOTEPOCHCONTINUECHAT000';
const RESET = '2026-12-01T09:00:00.000Z';
const OLD_CHAT = '7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

let db: Db;
let links: ChatLinkStore;
let facts: TurnAccountFacts;
let handed: TurnStartRequest[];
let made: number;
let refuseNew: boolean;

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
  // The new chat is not open: nothing has run there yet.
  accountFacts: async (question) =>
    question.sessionId === OLD_CHAT ? facts : { ...facts, chatOpen: false },
  async continueChat({ sessionId }) {
    if (refuseNew) return { refused: 'HISTORY_UNREADABLE' };
    return { sessionId: links.unstartedMoveFrom(sessionId)?.toSessionId ?? makeNewChat(sessionId) };
  },
};

beforeEach(() => {
  db = createTestDb();
  links = new ChatLinkStore(db);
  facts = OUT_OPEN;
  handed = [];
  made = 0;
  refuseNew = false;
  installRunRecord(db, {
    epoch: EPOCH,
    now: () => Date.parse('2026-11-30T12:00:00.000Z'),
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

/**
 * The production seat mover writes the link a moved seat's reports follow (DOR-3720): the real
 * factory and the real ledger, in the test runtime's world of accounts, with only the runtime's own
 * reads standing in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { eq, sessionMetadata, type Db } from '@dorkos/db';
import {
  noteBridgedSender,
  setContinuationHoldDb,
} from '../../../services/core/turn-power/continuation-hold.js';
import { RoomStore } from '../../../services/rooms/room-store.js';
import { RequiredRoomLaunchStore } from '../../../services/rooms/reseat/required-launch-store.js';
import { RoomSessionLedger } from '../../../services/rooms/session-bindings/room-session-ledger.js';
import { createRoomSeatMover } from '../room-seat-mover.js';
import { setTestAccountWorld } from '../../../services/rooms/reseat/test-account-world.js';

/** What happens in the old chat while its summary is written. */
const summary = vi.hoisted(() => ({ whileWritten: () => {} }));

vi.mock('../../../services/core/runtime-registry.js', () => ({
  runtimeRegistry: {
    has: () => false,
    requiredLaunches: () => new RequiredRoomLaunchStore(createTestDb()),
    getSessionSettings: async () => null,
    saveSessionSettings: async () => {},
  },
}));

vi.mock('../../../services/runtimes/shared/resolve-agent-runtime-type.js', () => ({
  resolveTurnRuntimeType: async () => 'claude-code',
}));

vi.mock('../../../services/session/resolution/resolve-session-defaults.js', () => ({
  readAgentExecutionDefaults: async () => ({}),
  resolveUnattendedPermissionMode: () => undefined,
}));

vi.mock('../../../services/session/fleet/carry-over-summary.js', () => ({
  gatherCarryOverSummary: async () => {
    summary.whileWritten();
    return 'SUMMARY';
  },
  runGitForSummary: async () => '',
}));

const SEAT = { roomId: 'room-1', authorId: 'ana', agentPath: '/agents/ana', sessionId: 'old-seat' };
const BY_HAND = { accountId: 'fresh', by: 'Dalton', hideAccounts: false };
const WORLD = {
  accounts: [{ id: 'spent', limited: true }, { id: 'fresh' }],
  startAccount: 'spent',
};

describe('createRoomSeatMover (DOR-3720)', () => {
  let ledger: RoomSessionLedger;

  /** The production mover, over a store that takes or refuses the move. */
  const moverWhere = (moved: boolean) =>
    createRoomSeatMover({
      store: { rebindRoomSession: () => moved, sessionLedger: ledger },
      transcripts: undefined,
      activity: () => undefined,
    });

  beforeEach(() => {
    ledger = new RoomSessionLedger(createTestDb());
    setTestAccountWorld(WORLD, true);
  });

  afterEach(() => setTestAccountWorld(null, true));

  it('writes the seat the old session held, once the room has moved it', async () => {
    const move = await moverWhere(true).byHand(SEAT, BY_HAND);

    expect(move).not.toBeNull();
    expect(ledger.seatMovedFrom('old-seat')).toMatchObject({ roomId: 'room-1', authorId: 'ana' });
  });

  it('writes the seat a chat held when admission carried its turn on in a new chat', () => {
    moverWhere(true).noteContinued(SEAT, 'entry-1', {
      fromChat: 'old-seat',
      toChat: 'new-chat',
      from: { id: 'spent', label: 'spent' },
      to: { id: 'fresh', label: 'fresh' },
    });

    expect(ledger.seatMovedFrom('old-seat')).toMatchObject({ roomId: 'room-1', authorId: 'ana' });
  });

  it('writes nothing when the room refuses the move', async () => {
    await moverWhere(false)
      .byHand(SEAT, BY_HAND)
      .catch(() => undefined);

    expect(ledger.seatMovedFrom('old-seat')).toBeUndefined();
  });
});

describe('a room agent’s fresh chat keeps the old chat’s records', () => {
  let db: Db;
  let store: RoomStore;

  const mover = () =>
    createRoomSeatMover({ store, transcripts: undefined, activity: () => undefined });
  const seated = () => store.getRoomSession(SEAT.roomId, SEAT.authorId);
  const rowOf = (id: string) =>
    db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, id)).get();

  beforeEach(() => {
    db = createTestDb();
    setContinuationHoldDb(db);
    store = new RoomStore(db);
    const createdAt = new Date().toISOString();
    store.bindRoomSession(SEAT.roomId, SEAT.authorId, SEAT.sessionId, createdAt);
    db.insert(sessionMetadata)
      .values({ sessionId: SEAT.sessionId, createdAt, launchOrigin: 'relay-binding' })
      .run();
    noteBridgedSender(SEAT.sessionId, { marked: false, bridged: true }, true);
    setTestAccountWorld(WORLD, true);
  });

  afterEach(() => {
    summary.whileWritten = () => {};
    setContinuationHoldDb(undefined);
    setTestAccountWorld(null, true);
  });

  it('saves what landed while the summary was written, with the move', async () => {
    summary.whileWritten = () =>
      noteBridgedSender(SEAT.sessionId, { marked: true, bridged: true }, true);

    await mover().byHand(SEAT, BY_HAND);

    expect(seated()).not.toBe(SEAT.sessionId);
    expect(rowOf(seated()!)).toMatchObject({ bridgedSender: 'carried', lastTurnHeld: true });
  });

  it('writes nothing when there is nothing to keep', async () => {
    await mover().byHand(SEAT, BY_HAND);

    expect(seated()).not.toBe(SEAT.sessionId);
    expect(rowOf(seated()!)).toBeUndefined();
  });

  it.each([
    ['read', 'ALTER TABLE session_metadata RENAME COLUMN last_turn_teammates TO gone'],
    [
      'saved',
      `CREATE TRIGGER full BEFORE INSERT ON session_metadata
         BEGIN SELECT RAISE(ABORT, 'disk full'); END`,
    ],
  ])('leaves the agent in its chat when the records cannot be %s', async (_what, breakIt) => {
    noteBridgedSender(SEAT.sessionId, { marked: true, bridged: true }, true);
    db.$client.exec(breakIt);

    await expect(mover().byHand(SEAT, BY_HAND)).rejects.toMatchObject({
      code: 'AGENT_RECORDS_UNREADABLE',
    });

    expect(seated()).toBe(SEAT.sessionId);
  });
});

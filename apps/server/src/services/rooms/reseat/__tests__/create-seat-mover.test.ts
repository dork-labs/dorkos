/**
 * The production seat mover writes the link a moved seat's reports follow (DOR-3720): the real
 * factory and the real ledger, in the test runtime's world of accounts, with only the runtime's own
 * reads standing in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { RequiredRoomLaunchStore } from '../required-launch-store.js';
import { RoomSessionLedger } from '../../session-bindings/room-session-ledger.js';
import { createRoomSeatMover } from '../create-seat-mover.js';
import { setTestAccountWorld } from '../test-account-world.js';

vi.mock('../../../core/runtime-registry.js', () => ({
  runtimeRegistry: {
    has: () => false,
    requiredLaunches: () => new RequiredRoomLaunchStore(createTestDb()),
    getSessionSettings: async () => null,
    saveSessionSettings: async () => {},
  },
}));

vi.mock('../../../runtimes/shared/resolve-agent-runtime-type.js', () => ({
  resolveTurnRuntimeType: async () => 'claude-code',
}));

vi.mock('../../../session/resolution/resolve-session-defaults.js', () => ({
  readAgentExecutionDefaults: async () => ({}),
  resolveUnattendedPermissionMode: () => undefined,
}));

vi.mock('../../../session/fleet/carry-over-summary.js', () => ({
  gatherCarryOverSummary: async () => 'SUMMARY',
  runGitForSummary: async () => '',
}));

const SEAT = { roomId: 'room-1', authorId: 'ana', agentPath: '/agents/ana', sessionId: 'old-seat' };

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
    setTestAccountWorld(
      { accounts: [{ id: 'spent', limited: true }, { id: 'fresh' }], startAccount: 'spent' },
      true
    );
  });

  afterEach(() => setTestAccountWorld(null, true));

  const BY_HAND = { accountId: 'fresh', by: 'Dorian', hideAccounts: false };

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

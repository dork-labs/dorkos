/**
 * Shared `ChatBirthSources` conformance suite (C19): the behavior every store of the space rows a
 * chat's birth reads clears, the local SQLite one today and the space store's half next.
 *
 * `chatBirthSourcesConformance(name, makeHarness)` registers a `describe` block that asserts the
 * contract in `@dorkos/shared/turn-start-hooks` against any backend, given a factory for an empty
 * store, the transaction it reads in, and a way to seed each row.
 *
 * What it asserts: every read is empty for a row that is not there; an agent, a room seat, an
 * author (a retired one with its time) and a chat message receipt read back as seeded; a draft's
 * source is recorded once, reads back exactly, is refused a second time, and is retired once; a
 * chat's connected-app choice goes along to the chat continuing it, and is taken back from it alone.
 *
 * What it does not: who may birth a chat (the birth write checks that, `session-birth-write.ts`).
 *
 * @module test-utils/chat-birth-sources-conformance
 */
import { describe, expect, it } from 'vitest';
import type {
  BirthAgentRow,
  BirthAuthorRow,
  BirthChatReceiptRow,
  BirthRoomSeatRow,
  ChatBirthSources,
  DraftSourceRow,
} from '@dorkos/shared/turn-start-hooks';

/** One empty store, the transaction it reads in, and how to seed what it reads. */
export interface ChatBirthSourcesUnderTest<D> {
  /** The store under test. */
  sources: ChatBirthSources<D>;
  /** The database or transaction every call is made in. */
  tx: D;
  /** Register an agent. */
  seedAgent(row: BirthAgentRow): void;
  /** Seat `authorId` in `roomId` with the chat `row.sessionId`. */
  seedRoomSeat(roomId: string, authorId: string, row: BirthRoomSeatRow): void;
  /** Add a room author. */
  seedAuthor(authorId: string, row: BirthAuthorRow): void;
  /** Add a chat message receipt. */
  seedChatReceipt(receiptId: string, row: BirthChatReceiptRow): void;
  /** Add an unbound chat a draft source can belong to. */
  seedChat(sessionId: string): void;
  /** Turn a connected app off for one chat. */
  seedAppOff(sessionId: string): void;
  /** Whether a connected app is turned off for one chat. */
  appOff(sessionId: string): boolean;
}

const STAMP = '2026-12-01T00:00:00.000Z';

/** A person draft's source at a saved agent. */
function draftFor(sessionId: string): DraftSourceRow {
  return {
    sessionId,
    ownerId: 'owner-demo',
    sourceKind: 'person-agent',
    locationId: null,
    registeredAgentId: 'agent-demo',
    sourcePath: '/projects/demo-agent',
    sourceCreatedAt: STAMP,
  };
}

/** Record a source, counting a refusal that throws as no rows written. */
function recordOrRefuse<D>(store: ChatBirthSourcesUnderTest<D>, row: DraftSourceRow): number {
  try {
    return store.sources.recordDraftSource(store.tx, row);
  } catch {
    return 0;
  }
}

/**
 * Register the conformance suite for one `ChatBirthSources` backend.
 *
 * @param name - The `describe` block's name.
 * @param makeHarness - A fresh, empty store per case.
 */
export function chatBirthSourcesConformance<D>(
  name: string,
  makeHarness: () => ChatBirthSourcesUnderTest<D>
): void {
  describe(name, () => {
    it('reads nothing for rows that are not there', () => {
      const { sources, tx } = makeHarness();
      expect(sources.agent(tx, 'agent-missing')).toBeUndefined();
      expect(sources.sessionHasRoomSeat(tx, 'chat-missing')).toBe(false);
      expect(sources.roomSeat(tx, 'room-missing', 'author-missing')).toBeUndefined();
      expect(sources.author(tx, 'author-missing')).toBeUndefined();
      expect(sources.chatReceipt(tx, 'receipt-missing')).toBeUndefined();
      expect(sources.draftSource(tx, 'chat-missing')).toBeUndefined();
      expect(sources.retireDraftSource(tx, 'chat-missing')).toBe(0);
    });

    it('reads an agent as it was registered', () => {
      const store = makeHarness();
      const agent: BirthAgentRow = {
        id: 'agent-demo',
        projectPath: '/projects/demo-agent',
        registeredAt: STAMP,
        runtime: 'opencode',
      };
      store.seedAgent(agent);
      expect(store.sources.agent(store.tx, 'agent-demo')).toMatchObject(agent);
    });

    it('reads a room seat by room and author, and by its chat', () => {
      const store = makeHarness();
      const seat: BirthRoomSeatRow = { sessionId: 'chat-seat', createdAt: STAMP };
      store.seedRoomSeat('room-demo', 'author-demo', seat);
      expect(store.sources.roomSeat(store.tx, 'room-demo', 'author-demo')).toMatchObject(seat);
      expect(store.sources.roomSeat(store.tx, 'room-demo', 'author-other')).toBeUndefined();
      expect(store.sources.sessionHasRoomSeat(store.tx, 'chat-seat')).toBe(true);
    });

    it('reads an author, and a retired one with the time it retired', () => {
      const store = makeHarness();
      const active: BirthAuthorRow = {
        kind: 'agent',
        naturalKey: '/projects/demo-agent',
        retiredAt: null,
      };
      const retired: BirthAuthorRow = {
        ...active,
        naturalKey: '/projects/old-agent',
        retiredAt: STAMP,
      };
      store.seedAuthor('author-active', active);
      store.seedAuthor('author-retired', retired);
      expect(store.sources.author(store.tx, 'author-active')).toMatchObject(active);
      expect(store.sources.author(store.tx, 'author-retired')).toMatchObject(retired);
    });

    it('reads a chat message receipt as it was written', () => {
      const store = makeHarness();
      const receipt: BirthChatReceiptRow = {
        toSessionId: 'chat-to',
        fromSessionId: 'chat-from',
        fromAgentPath: '/projects/sender-agent',
        queueMessageId: 'queue-demo',
        deliveryRoute: 'chat',
      };
      store.seedChatReceipt('receipt-demo', receipt);
      expect(store.sources.chatReceipt(store.tx, 'receipt-demo')).toMatchObject(receipt);
    });

    it('records a draft source once, reads it back exactly, and refuses a second', () => {
      const store = makeHarness();
      store.seedChat('chat-draft');
      const draft = draftFor('chat-draft');
      expect(store.sources.recordDraftSource(store.tx, draft)).toBe(1);
      expect(store.sources.draftSource(store.tx, 'chat-draft')).toEqual(draft);
      const second = { ...draft, sourcePath: '/projects/other-agent' };
      expect(recordOrRefuse(store, second)).toBe(0);
      expect(store.sources.draftSource(store.tx, 'chat-draft')).toEqual(draft);
    });

    it('retires a draft source once', () => {
      const store = makeHarness();
      store.seedChat('chat-draft');
      store.sources.recordDraftSource(store.tx, draftFor('chat-draft'));
      expect(store.sources.retireDraftSource(store.tx, 'chat-draft')).toBe(1);
      expect(store.sources.retireDraftSource(store.tx, 'chat-draft')).toBe(0);
      expect(store.sources.draftSource(store.tx, 'chat-draft')).toBeUndefined();
    });

    it('carries an app choice to the chat that continues another, and takes back only that one', () => {
      const { sources, tx, seedAppOff, appOff } = makeHarness();
      seedAppOff('chat-old');
      sources.carryConnectionChoices(tx, ['chat-other', 'chat-old'], 'chat-new');
      expect(appOff('chat-new')).toBe(true);
      sources.dropConnectionChoices(tx, 'chat-new');
      expect(appOff('chat-new')).toBe(false);
      expect(appOff('chat-old')).toBe(true);
    });
  });
}

/**
 * Who published a page, from which room, and what kind it is (DOR-5777): read
 * from the app's own record of the turn that saved it, never from a tool's
 * input. Made-up people: Maya owns the install, Juniper is her agent.
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { attributionsOf, type AttributionDeps } from '../page-attribution.js';
import { createPageRecordStore, type PageRecord, type VersionProvenance } from '../page-records.js';
import {
  AS_GUEST,
  AS_JUNIPER,
  AS_MAYA,
  DECK,
  JUNIPER_ID,
  deckPort,
  ran,
  usePageHarness,
} from './page-fixtures.js';

const ROOM = { roomId: 'room-launch', name: '#launch' };

/** The room each chat's page counts for now; a test may change it, as a moved seat does. */
let roomIds: Record<string, string> = {};
let roomsUnreadable = false;
/** Every room lookup asked: the chat, and the time a version was saved. */
let lookups: [string, string | undefined][] = [];
/** When Juniper's seat moved off the chat; unset while it holds it. */
let movedAt: string | undefined;
/** The clock a version is saved by; unset for the real one. */
let clock: string | undefined;
beforeEach(() => {
  roomIds = { [AS_JUNIPER.sessionId]: ROOM.roomId };
  roomsUnreadable = false;
  lookups = [];
  movedAt = undefined;
  clock = undefined;
});

const h = usePageHarness({
  copy: deckPort(() => ({ 'index.html': '<h1>Q3 deck</h1>' })),
  deps: () => ({
    agentNameOf: (id) => (id === JUNIPER_ID ? 'Juniper' : undefined),
    pageRoomIdOf: (chatId, savedAt) => {
      lookups.push([chatId, savedAt]);
      if (roomsUnreadable) throw new Error('database is locked');
      if (movedAt && !(savedAt && savedAt <= movedAt)) return undefined;
      return roomIds[chatId];
    },
    now: () => (clock ? new Date(clock) : new Date()),
    channelNamed: (roomId) => (roomId === ROOM.roomId ? ROOM : undefined),
  }),
});

describe('a published page names who published it and from where', () => {
  it('answers the publisher, the room and the kind on the list and on the page', async () => {
    const published = await h.publish(AS_JUNIPER, DECK);
    const expected = {
      publisher: { agentId: JUNIPER_ID, name: 'Juniper' },
      room: ROOM,
      kind: 'site',
    };
    expect(published.page).toMatchObject(expected);
    const { items } = ran(await h.call('page.list', {}, AS_JUNIPER));
    expect(items).toEqual([expect.objectContaining(expected)]);
    const { page } = ran(await h.call('page.get', { pageId: published.pageId }, AS_JUNIPER));
    expect(page).toMatchObject(expected);
  });

  it('answers nulls for a page the app has no record of', async () => {
    const published = await h.publish(AS_JUNIPER, DECK);
    await createPageRecordStore(h.home).forget(String(published.pageId));
    const { items } = ran(await h.call('page.list', {}, AS_JUNIPER));
    expect(items).toEqual([expect.objectContaining({ publisher: null, room: null, kind: null })]);
  });
});

describe('the room stamped on a version', () => {
  const roomNow = async () =>
    (ran(await h.call('page.list', {}, AS_JUNIPER)).items as unknown as { room: unknown }[])[0]
      ?.room;
  const stamps = async (pageId: unknown) =>
    (await createPageRecordStore(h.home).get(String(pageId)))?.versions;

  it('stays with the page when the chat answers no room later', async () => {
    const { pageId } = await h.publish(AS_JUNIPER, DECK);
    expect((await stamps(pageId))?.['1']?.room).toBe(`dork:room:${ROOM.roomId}`);
    roomIds = {};
    expect(await roomNow()).toEqual(ROOM);
  });

  it('stays "none" when the chat, or a later version, has a room', async () => {
    roomIds = {};
    const { pageId } = await h.publish(AS_JUNIPER, DECK);
    expect((await stamps(pageId))?.['1']?.room).toBeNull();
    roomIds = { [AS_JUNIPER.sessionId]: ROOM.roomId };
    ran(await h.update(pageId, AS_JUNIPER));
    expect((await stamps(pageId))?.['2']?.room).toBe(`dork:room:${ROOM.roomId}`);
    expect(await roomNow()).toBeNull();
  });

  it('is left out when the lookup fails, so the page is still recorded and finds its room later', async () => {
    roomsUnreadable = true;
    const { pageId, page } = await h.publish(AS_JUNIPER, DECK);
    expect(page).toMatchObject({ publisher: { agentId: JUNIPER_ID }, room: null });
    expect((await stamps(pageId))?.['1']).not.toHaveProperty('room');
    roomsUnreadable = false;
    expect(await roomNow()).toEqual(ROOM);
  });

  it('comes from the calling chat, never from the input', async () => {
    roomIds = {};
    const { digest } = ran(await h.call('page.preview', { source: DECK, title: 'Q3' }, AS_JUNIPER));
    const input = { source: DECK, title: 'Q3', expectDigest: digest };
    for (const extra of [
      { room: `dork:room:${ROOM.roomId}` },
      { roomId: ROOM.roomId },
      { sessionId: 'chat-in-room' },
    ]) {
      await expect(h.call('page.publish', { ...input, ...extra }, AS_JUNIPER)).rejects.toThrow();
    }
    // A person with no chat has no room to stamp.
    const context = { ...AS_JUNIPER, sessionId: undefined };
    const { pageId } = ran(await h.call('page.publish', input, context));
    expect((await stamps(pageId))?.['1']).toMatchObject({ chat: null, room: null });
  });
});

describe('a page saved before rooms were stamped', () => {
  /** A page of Juniper's as an older DorkOS recorded it: no room stamp. */
  async function olderPage(): Promise<string> {
    roomsUnreadable = true;
    const { pageId } = await h.publish(AS_JUNIPER, DECK);
    roomsUnreadable = false;
    expect(await stampOf(String(pageId))).toBeUndefined();
    lookups = [];
    return String(pageId);
  }
  const stampOf = async (pageId: string) =>
    (await createPageRecordStore(h.home).get(pageId))?.versions['1']?.room;
  const listed = async (input: object = {}) =>
    ran(await h.call('page.list', input, AS_JUNIPER)).items as unknown as { room: unknown }[];

  it('is looked up by when it was saved, once, and keeps the room after the seat is gone', async () => {
    const pageId = await olderPage();
    const at = (await createPageRecordStore(h.home).get(pageId))!.versions['1']!.at;
    expect((await listed())[0]?.room).toEqual(ROOM);
    expect(await stampOf(pageId)).toBe(`dork:room:${ROOM.roomId}`);
    roomIds = {};
    expect(await listed({ roomId: ROOM.roomId })).toHaveLength(1);
    expect(lookups).toEqual([[AS_JUNIPER.sessionId, at]]);
  });

  it('keeps the room when one page is read, too', async () => {
    const pageId = await olderPage();
    expect(ran(await h.call('page.get', { pageId }, AS_JUNIPER)).page?.room).toEqual(ROOM);
    expect(await stampOf(pageId)).toBe(`dork:room:${ROOM.roomId}`);
  });

  it('is not stamped "none" when no room is found, or the lookup fails', async () => {
    const pageId = await olderPage();
    roomIds = {};
    expect((await listed())[0]?.room).toBeNull();
    roomsUnreadable = true;
    expect((await listed())[0]?.room).toBeNull();
    expect(await stampOf(pageId)).toBeUndefined();
  });

  it.each([
    ['before, then after', ['2026-12-08T09:00:00.000Z', '2026-12-10T09:00:00.000Z']],
    ['after, then before', ['2026-12-10T09:00:00.000Z', '2026-12-08T09:00:00.000Z']],
  ])('gets its own answer beside another page of the same chat: %s the move', async (_, times) => {
    const saved: [string, string][] = [];
    for (const at of times) {
      clock = at;
      saved.push([await olderPage(), at]);
    }
    movedAt = '2026-12-09T09:00:00.000Z';
    const rows = (await listed()) as { pageId: string; room: unknown }[];
    expect(rows).toHaveLength(2);
    for (const [pageId, at] of saved) {
      const before = at < movedAt;
      expect(rows.find((row) => row.pageId === pageId)?.room).toEqual(before ? ROOM : null);
      expect(await stampOf(pageId)).toBe(before ? `dork:room:${ROOM.roomId}` : undefined);
    }
  });

  it('stays gone when it is taken down between the read and the write', async () => {
    let pageId = '';
    let writes = 0;
    h.build({
      records: (home) => {
        const store = createPageRecordStore(home);
        return {
          ...store,
          keepRooms: async (found) => {
            writes += 1;
            await store.forget(pageId);
            await store.keepRooms(found);
          },
        };
      },
    });
    pageId = await olderPage();
    writes = 0;
    await listed();
    expect(writes).toBe(1);
    expect(await createPageRecordStore(h.home).all()).toEqual({});
  });

  it('still shows its room when the stamp will not save', async () => {
    h.build({
      records: (home) => ({
        ...createPageRecordStore(home),
        keepRooms: async () => {
          throw new Error('made-up: no space left on the disk');
        },
      }),
    });
    const pageId = await olderPage();
    expect((await listed())[0]?.room).toEqual(ROOM);
    expect(await stampOf(pageId)).toBeUndefined();
  });
});

describe('filtering the list by room or agent', () => {
  it('keeps only the pages the room or agent published', async () => {
    const published = await h.publish(AS_JUNIPER, DECK);
    const ids = async (input: object) =>
      (ran(await h.call('page.list', input, AS_MAYA)).items as unknown as { pageId: string }[]).map(
        (row) => row.pageId
      );
    expect(await ids({ roomId: ROOM.roomId })).toEqual([published.pageId]);
    expect(await ids({ agentId: JUNIPER_ID })).toEqual([published.pageId]);
    expect(await ids({ roomId: ROOM.roomId, agentId: JUNIPER_ID })).toEqual([published.pageId]);
    expect(await ids({ roomId: 'room-other' })).toEqual([]);
    expect(await ids({ agentId: '01KJ5Z8Y3M2N4P6Q8R0S2T4XXX' })).toEqual([]);
  });

  it('shows a room guest none of the owner`s pages, filtered or not', async () => {
    await h.publish(AS_JUNIPER, DECK);
    for (const input of [{}, { roomId: ROOM.roomId }, { agentId: JUNIPER_ID }]) {
      expect(ran(await h.call('page.list', input, AS_GUEST))).toEqual({
        items: [],
        nextCursor: null,
      });
    }
  });
});

const NAMES: AttributionDeps = {
  agentNameOf: (id) => (id === JUNIPER_ID ? 'Juniper' : undefined),
  pageRoomIdOf: (chatId) => (chatId === 'chat-in-room' ? ROOM.roomId : undefined),
  channelNamed: (roomId) => (roomId === ROOM.roomId ? ROOM : undefined),
  records: { keepRooms: async () => undefined },
};

/** One record's attribution. */
const attributionOf = async (deps: AttributionDeps, record: PageRecord) =>
  (await attributionsOf(deps, { pg_1: record }))('pg_1');

/** One version's stamp. */
function saved(savedBy: string | null, chat: string | null): VersionProvenance {
  return { savedBy, chat, readOutsideWords: false, at: '2026-12-08T09:00:00.000Z' };
}

/** A record of web files with these versions. */
function recordOf(versions: Record<string, VersionProvenance>): PageRecord {
  return { source: { kind: 'web_files', path: 'deck' }, versions };
}

describe('attributionsOf', () => {
  it('names no publisher for a person, and no room for a direct chat', async () => {
    const record = recordOf({ '1': saved('dork:person:acct-maya', 'dork:chat:chat-direct') });
    expect(await attributionOf(NAMES, record)).toEqual({
      publisher: null,
      room: null,
      kind: 'site',
    });
  });

  it('names no publisher for an agent no longer registered', async () => {
    const record = recordOf({ '1': saved('dork:agent:01KJGONE0000000000000000AA', null) });
    expect((await attributionOf(NAMES, record)).publisher).toBeNull();
  });

  it('reads the earliest version kept, not the newest', async () => {
    const record = recordOf({
      '10': saved('dork:person:acct-maya', null),
      '2': saved(`dork:agent:${JUNIPER_ID}`, 'dork:chat:chat-in-room'),
    });
    expect(await attributionOf(NAMES, record)).toEqual({
      publisher: { agentId: JUNIPER_ID, name: 'Juniper' },
      room: ROOM,
      kind: 'site',
    });
  });

  it('goes by a stamp over the chat, and shows no room for one that is gone or malformed', async () => {
    const roomFor = async (room: string | null) => {
      const version = { ...saved(null, 'dork:chat:chat-in-room'), room };
      return (await attributionOf(NAMES, recordOf({ '1': version }))).room;
    };
    expect(await roomFor(`dork:room:${ROOM.roomId}`)).toEqual(ROOM);
    for (const bad of [null, 'dork:room:room-gone', `dork:chat:${ROOM.roomId}`, 'not a room']) {
      expect(await roomFor(bad)).toBeNull();
    }
  });

  it('calls a doc a doc and a mini app a site', async () => {
    const one = { '1': saved(null, null) };
    const doc: PageRecord = { source: { kind: 'doc', path: 'notes.md' }, versions: one };
    const app: PageRecord = { source: { kind: 'mini_app', extensionId: 'board' }, versions: one };
    expect((await attributionOf(NAMES, doc)).kind).toBe('doc');
    expect((await attributionOf(NAMES, app)).kind).toBe('site');
  });
});

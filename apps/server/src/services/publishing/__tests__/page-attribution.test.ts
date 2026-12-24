/**
 * Who published a page, from which room, and what kind it is (DOR-5777): read
 * from the app's own record of the turn that saved it, never from a tool's
 * input. Made-up people: Maya owns the install, Juniper is her agent.
 */
import { describe, expect, it } from 'vitest';

import { attributionOf, type AttributionDeps } from '../page-attribution.js';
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

const h = usePageHarness({
  copy: deckPort(() => ({ 'index.html': '<h1>Q3 deck</h1>' })),
  deps: () => ({
    agentNameOf: (id) => (id === JUNIPER_ID ? 'Juniper' : undefined),
    roomOfChat: (chatId) => (chatId === AS_JUNIPER.sessionId ? ROOM : undefined),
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
  roomOfChat: (chatId) => (chatId === 'chat-in-room' ? ROOM : undefined),
};

/** One version's stamp. */
function saved(savedBy: string | null, chat: string | null): VersionProvenance {
  return { savedBy, chat, readOutsideWords: false, at: '2026-12-08T09:00:00.000Z' };
}

/** A record of web files with these versions. */
function recordOf(versions: Record<string, VersionProvenance>): PageRecord {
  return { source: { kind: 'web_files', path: 'deck' }, versions };
}

describe('attributionOf', () => {
  it('names no publisher for a person, and no room for a direct chat', () => {
    const record = recordOf({ '1': saved('dork:person:acct-maya', 'dork:chat:chat-direct') });
    expect(attributionOf(NAMES, record)).toEqual({ publisher: null, room: null, kind: 'site' });
  });

  it('names no publisher for an agent no longer registered', () => {
    const record = recordOf({ '1': saved('dork:agent:01KJGONE0000000000000000AA', null) });
    expect(attributionOf(NAMES, record).publisher).toBeNull();
  });

  it('reads the earliest version kept, not the newest', () => {
    const record = recordOf({
      '10': saved('dork:person:acct-maya', null),
      '2': saved(`dork:agent:${JUNIPER_ID}`, 'dork:chat:chat-in-room'),
    });
    expect(attributionOf(NAMES, record)).toEqual({
      publisher: { agentId: JUNIPER_ID, name: 'Juniper' },
      room: ROOM,
      kind: 'site',
    });
  });

  it('calls a doc a doc and a mini app a site', () => {
    const one = { '1': saved(null, null) };
    const doc: PageRecord = { source: { kind: 'doc', path: 'notes.md' }, versions: one };
    const app: PageRecord = { source: { kind: 'mini_app', extensionId: 'board' }, versions: one };
    expect(attributionOf(NAMES, doc).kind).toBe('doc');
    expect(attributionOf(NAMES, app).kind).toBe('site');
  });
});

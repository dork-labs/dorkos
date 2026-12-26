/**
 * The app's record of each page, as the capabilities use it (spec
 * `publish-and-share` §4.2, §8.5, §8.6): a version a turn that read outside
 * words saved marks a later reader's turn; a deleted version is dropped and
 * marks no one; and once DorkOS Publish saved a change, a record that will not
 * save never turns it into a failure, and the audit row is still written.
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { createPageRecordStore, type PageRecordStore } from '../page-records.js';
import { AS_JUNIPER, AS_MAYA, DECK, deckPort, ran, usePageHarness } from './page-fixtures.js';

let deck: Record<string, string> = {};
const h = usePageHarness({ copy: deckPort(() => deck) });

beforeEach(() => {
  deck = { 'index.html': '<h1>Q3 deck</h1>' };
});

describe('a version saved by a turn that read outside words (§8.5)', () => {
  it('marks the turn of a later page.list and page.get reader', async () => {
    h.readOutside = true;
    const published = await h.publish(AS_JUNIPER, DECK);
    h.readOutside = false;
    expect(h.marked).toEqual([]);
    ran(await h.call('page.list', {}, AS_MAYA));
    expect(h.marked).toHaveLength(1);
    ran(await h.call('page.get', { pageId: published.pageId }, AS_MAYA));
    expect(h.marked).toHaveLength(2);
  });

  it('marks no reader of a page every turn saved clean', async () => {
    const published = await h.publish(AS_JUNIPER, DECK);
    ran(await h.call('page.list', {}, AS_MAYA));
    ran(await h.call('page.get', { pageId: published.pageId }, AS_MAYA));
    expect(h.marked).toEqual([]);
  });
});

describe('a version DorkOS Publish deleted (C4)', () => {
  it('is dropped from the record, so it marks no reader', async () => {
    h.build({ limits: { versionsKept: 1 } });
    h.readOutside = true;
    const published = await h.publish(AS_JUNIPER, DECK);
    h.readOutside = false;
    deck = { 'index.html': '<h1>Q3 deck, again</h1>' };
    expect(await h.update(published.pageId, AS_JUNIPER)).toMatchObject({
      ok: true,
      value: { version: 2, versionsDeleted: [1] },
    });
    const record = await createPageRecordStore(h.home).get(String(published.pageId));
    expect(Object.keys(record?.versions ?? {})).toEqual(['2']);
    h.marked.length = 0;
    ran(await h.call('page.get', { pageId: published.pageId }, AS_MAYA));
    expect(h.marked).toEqual([]);
  });
});

/** A record store whose every write fails, as a full disk would. */
const refusingRecords = (): PageRecordStore => ({
  get: async () => undefined,
  all: async () => ({}),
  saveVersion: async () => {
    throw new Error('made-up: no space left on the disk');
  },
  keepRooms: async () => {
    throw new Error('made-up: no space left on the disk');
  },
  forget: async () => {
    throw new Error('made-up: no space left on the disk');
  },
});

describe('a record that will not save, after DorkOS Publish saved the change (S5)', () => {
  it('still answers the publish and the take-down, and writes both audit rows', async () => {
    h.build({ records: refusingRecords });
    const published = await h.publish(AS_JUNIPER, DECK);
    expect(published).toMatchObject({ version: 1, audience: 'owner' });
    const takenDown = await h.call('page.take_down', { pageId: published.pageId }, AS_JUNIPER);
    expect(takenDown).toMatchObject({ ok: true, value: { takenDown: true } });
    expect(h.audits.map((a) => a.input.action)).toEqual(['page.published', 'page.taken_down']);
  });
});

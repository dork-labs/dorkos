/**
 * Who may copy what (spec `publish-and-share` §5.1's caller table, §8.3): only
 * a person names the agent whose folder holds a source; an agent copies from
 * its own folder; any other caller, and an agent the registry does not know,
 * reads no folder and hears `not_found`, the body a missing source gets.
 */
import { beforeEach, describe, expect, it } from 'vitest';

import type { PublishCopyRequest } from '../copy-port.js';
import {
  AS_JUNIPER,
  AS_MAYA,
  AS_PROGRAM,
  DECK,
  JUNIPER_ID,
  deckPort,
  ran,
  usePageHarness,
} from './page-fixtures.js';

const copies: PublishCopyRequest[] = [];
const h = usePageHarness({
  copy: deckPort(() => ({ 'index.html': '<h1>Q3 deck</h1>' }), copies),
});

beforeEach(() => {
  copies.length = 0;
});

const NAMED = { ...DECK, agentId: JUNIPER_ID };

describe('naming the agent whose folder holds a source', () => {
  it('lets a person name it', async () => {
    expect(await h.call('page.preview', { source: NAMED }, AS_MAYA)).toMatchObject({ ok: true });
    expect(copies).toHaveLength(1);
  });

  it.each([
    ['a program holding a key', AS_PROGRAM],
    ['a caller no door could name', {}],
  ])('answers not_found to %s, and copies nothing', async (_who, context) => {
    const missing = await h.call('page.preview', { source: { ...NAMED, path: 'gone' } }, AS_MAYA);
    copies.length = 0;
    const answer = await h.call('page.preview', { source: NAMED }, context);
    expect(answer).toMatchObject({ ok: false, payload: { code: 'PAGE_NOT_FOUND' } });
    expect(answer).toEqual(missing);
    expect(copies).toEqual([]);
  });

  it.each([
    ['a program holding a key', AS_PROGRAM],
    ['a caller no door could name', {}],
  ])('refuses %s a publish or an update before any work (Security, PS5)', async (_who, context) => {
    const page = await h.publish(AS_MAYA, NAMED);
    copies.length = 0;
    const publish = { source: NAMED, expectDigest: '0'.repeat(64) };
    const expect_ = {
      waysIn: { list: false, password: false, link: false },
      newestVersion: 1,
      pinnedVersion: null,
      shownDigest: '0'.repeat(64),
      passwordGeneration: 0,
    };
    const update = { pageId: page.pageId, expectDigest: '0'.repeat(64), expect: expect_ };
    for (const [id, input] of [
      ['page.publish', publish],
      ['page.update', update],
    ] as const) {
      expect(await h.call(id, input, context)).toMatchObject({
        ok: false,
        payload: { code: 'PAGE_PROGRAM_CANNOT_PUBLISH' },
      });
    }
    expect(copies).toEqual([]);
  });

  it('lets an agent copy from its own folder, recorded under its id', async () => {
    const published = await h.publish(AS_JUNIPER, DECK);
    const detail = ran(await h.call('page.get', { pageId: published.pageId }, AS_JUNIPER));
    expect(detail.source).toEqual({ ...DECK, agentId: JUNIPER_ID });
  });
});

describe('an agent the registry does not know (C3)', () => {
  it('copies nothing and publishes nothing, rather than publishing with no agent named', async () => {
    h.build({ agents: {} });
    const answer = await h.call('page.preview', { source: DECK }, AS_JUNIPER);
    expect(answer).toMatchObject({ ok: false, payload: { code: 'PAGE_NOT_FOUND' } });
    const publish = { source: DECK, expectDigest: '0'.repeat(64) };
    expect(await h.call('page.publish', publish, AS_JUNIPER)).toEqual(answer);
    expect(copies).toEqual([]);
    expect(await h.call('page.list', {}, AS_MAYA)).toMatchObject({ value: { items: [] } });
  });
});

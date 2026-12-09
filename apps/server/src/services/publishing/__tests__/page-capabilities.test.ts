/**
 * The page capabilities against DorkOS Publish's own test service, in process
 * (spec `publish-and-share` §19, step PS5): the real registry and gate, the
 * contract's test service, a temp data directory for the app's records, and a
 * fake copy maker behind the one port. Made-up people: Maya owns the install,
 * Juniper is her agent.
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { sha256 } from '../../../../../../packages/cloud-api/src/__tests__/support/publish-test-store.js';
import { toolRefusalProblem } from '../../../routes/capability-refusals.js';
import type { PublishCopyRequest } from '../copy-port.js';
import {
  AS_JUNIPER,
  AS_MAYA,
  DECK,
  DECK_LEFT_OUT as LEFT_OUT,
  JUNIPER_ID,
  MAYA_KEY,
  PUBLISH_ORIGIN,
  READ_ONLY_KEY,
  deckPort,
  ran,
  refused,
  usePageHarness,
} from './page-fixtures.js';

const SECRET_LINE = 'API_TOKEN=made-up-secret-in-dot-env';

let folder: Record<string, string> = {};
const copies: PublishCopyRequest[] = [];

const h = usePageHarness({ copy: deckPort(() => folder, copies) });

beforeEach(() => {
  folder = { 'index.html': '<h1>Q3 deck</h1>', 'app.js': 'start(1)' };
  copies.length = 0;
});

/** The files DorkOS Publish holds for one version. */
async function storedFiles(pageId: string, version: number) {
  const res = await h.service.fetch(
    new Request(`${PUBLISH_ORIGIN}/v1/publish/pages/${pageId}/versions/${version}/files`, {
      headers: { authorization: `Bearer ${MAYA_KEY}` },
    })
  );
  return ((await res.json()) as { files: { path: string; sha256: string }[] }).files;
}

describe('an install not set up for published pages (PP11)', () => {
  it('answers no_account with the canvas offer before any file is read', async () => {
    h.key = undefined;
    for (const [id, input] of [
      ['page.preview', { source: DECK }],
      ['page.publish', { source: DECK, expectDigest: '0'.repeat(64) }],
      [
        'page.update',
        {
          pageId: 'pg_1',
          expectDigest: '0'.repeat(64),
          expect: {
            waysIn: { list: false, password: false, link: false },
            newestVersion: 1,
            pinnedVersion: null,
            shownDigest: '0'.repeat(64),
            passwordGeneration: 0,
          },
        },
      ],
    ] as const) {
      const answer = await h.call(id, input, AS_JUNIPER);
      expect(answer.ok ? null : answer.payload).toMatchObject({
        code: 'PUBLISHING_UNAVAILABLE',
        reason: 'no_account',
        offer: 'canvas',
      });
    }
    expect(copies).toEqual([]);
    const problem = toolRefusalProblem(
      refused(await h.call('page.preview', { source: DECK }, AS_JUNIPER))
    );
    expect(problem).toMatchObject({
      status: 409,
      code: 'publishing_unavailable',
      reason: 'no_account',
      offer: 'canvas',
    });
  });

  it('answers key_refused for a key the service refuses, and key_lacks_ability for one that cannot publish', async () => {
    h.key = 'made-up-key-nobody-knows';
    expect(await h.call('page.preview', { source: DECK }, AS_JUNIPER)).toMatchObject({
      payload: { reason: 'key_refused' },
    });
    h.key = READ_ONLY_KEY;
    expect(await h.call('page.preview', { source: DECK }, AS_JUNIPER)).toMatchObject({
      payload: { reason: 'key_lacks_ability' },
    });
    expect(copies).toEqual([]);
  });
});

describe('publishing a folder of web files', () => {
  it('saves a private page holding only the listed files, which a later edit never changes (PP6, PP14)', async () => {
    const published = await h.publish(AS_JUNIPER, DECK);
    expect(published).toMatchObject({
      audience: 'owner',
      version: 1,
      ref: `dork:page:${String(published.pageId)}`,
      leftOut: LEFT_OUT,
    });
    expect(published.page.waysIn).toEqual({ list: false, password: false, link: false });
    const first = await storedFiles(String(published.pageId), 1);
    expect(first.map((f) => f.path).sort()).toEqual(['app.js', 'index.html']);
    folder['index.html'] = '<h1>Q3 deck, edited</h1>';
    expect(await storedFiles(String(published.pageId), 1)).toEqual(first);
    expect(first.find((f) => f.path === 'index.html')?.sha256).toBe(sha256('<h1>Q3 deck</h1>'));
  });

  it('refuses a stale digest with the new list, and saves nothing (PP19)', async () => {
    const { digest } = ran(await h.call('page.preview', { source: DECK }, AS_JUNIPER));
    folder['app.js'] = 'start(2)';
    const payload = refused(
      await h.call('page.publish', { source: DECK, expectDigest: digest }, AS_JUNIPER)
    );
    expect(payload.code).toBe('PAGE_SOURCE_CHANGED');
    expect(payload.preview.digest).not.toBe(digest);
    expect(toolRefusalProblem(payload)).toMatchObject({ status: 412, code: 'source_changed' });
    expect(await h.call('page.list', {}, AS_JUNIPER)).toMatchObject({ value: { items: [] } });
  });

  it('passes on a limit DorkOS Publish states, and saves nothing (PP25)', async () => {
    h.build({ limits: { versionFiles: 1 } });
    const { digest } = ran(await h.call('page.preview', { source: DECK }, AS_JUNIPER));
    const payload = refused(
      await h.call('page.publish', { source: DECK, expectDigest: digest }, AS_JUNIPER)
    );
    expect(payload).toMatchObject({ code: 'PAGE_PUBLISH_LIMIT', limit: 'version_files', max: 1 });
    expect(toolRefusalProblem(payload)).toMatchObject({
      status: 422,
      code: 'publish_limit',
      limit: 'version_files',
      max: 1,
    });
    expect(await h.call('page.list', {}, AS_JUNIPER)).toMatchObject({ value: { items: [] } });
  });

  it('answers not_found alike for another agent`s folder and a missing source', async () => {
    const other = await h.call(
      'page.preview',
      { source: { ...DECK, agentId: '01KJ5Z8Y3M2N4P6Q8R0S2T4V6X' } },
      AS_JUNIPER
    );
    const missing = await h.call(
      'page.preview',
      { source: { kind: 'web_files', path: '../maya' } },
      AS_JUNIPER
    );
    expect(other).toEqual(missing);
    expect(missing).toMatchObject({ payload: { code: 'PAGE_NOT_FOUND' } });
  });

  it('refuses to update a page others can open, and saves nothing, until PS6 asks (§9.2)', async () => {
    const published = await h.publish(AS_JUNIPER, DECK);
    const { page } = ran(await h.call('page.get', { pageId: published.pageId }, AS_JUNIPER));
    const { waysIn, newestVersion, pinnedVersion, shownDigest, passwordGeneration } = page;
    const expect_ = { waysIn, newestVersion, pinnedVersion, shownDigest, passwordGeneration };
    const shared = await h.service.fetch(
      new Request(`${PUBLISH_ORIGIN}/v1/publish/pages/${published.pageId}/ways`, {
        method: 'POST',
        headers: { authorization: `Bearer ${MAYA_KEY}`, 'content-type': 'application/json' },
        body: JSON.stringify({ link: true, expect: expect_ }),
      })
    );
    expect(shared.status).toBe(200);
    folder['app.js'] = 'start(2)';
    const payload = refused(await h.update(published.pageId, AS_JUNIPER));
    expect(payload).toMatchObject({ code: 'PAGE_NOT_PUBLISHABLE', reason: 'page_shared' });
    const after = ran(await h.call('page.get', { pageId: published.pageId }, AS_JUNIPER));
    expect(after.page).toMatchObject({ newestVersion: 1, waysIn: { link: true } });
    expect(h.audits.map((a) => a.input.action)).toEqual(['page.published']);
  });
});

describe('the audit record (PP12, the PS5 half)', () => {
  it('records on a take-down whose page it was and whether the turn read outside words', async () => {
    const published = await h.publish(AS_JUNIPER, DECK);
    h.readOutside = true;
    ran(await h.call('page.take_down', { pageId: published.pageId }, AS_MAYA));
    const row = h.audits.find((a) => a.input.action === 'page.taken_down')?.input;
    expect(row?.change).toEqual(
      expect.arrayContaining([
        { field: 'turnReadOutsideWords', after: true },
        { field: 'savedBy', before: [`dork:agent:${JUNIPER_ID}`] },
      ])
    );
    expect(row?.links?.refs).toContain(`dork:agent:${JUNIPER_ID}`);
  });

  it('records publish, update and take-down from Juniper`s turn and from Maya, with refs and no secret', async () => {
    let edits = 0;
    for (const [context, source] of [
      [AS_JUNIPER, DECK],
      [AS_MAYA, { ...DECK, agentId: JUNIPER_ID }],
    ] as const) {
      const published = await h.publish(context, source);
      folder['app.js'] = `start(${(edits += 1)})`;
      expect(await h.update(published.pageId, context)).toMatchObject({
        ok: true,
        value: { version: 2, shown: true },
      });
      expect(await h.call('page.take_down', { pageId: published.pageId }, context)).toMatchObject({
        ok: true,
      });
      expect(await h.call('page.get', { pageId: published.pageId }, context)).toMatchObject({
        payload: { code: 'PAGE_NOT_FOUND' },
      });
    }
    expect(h.audits.map((a) => a.input.action)).toEqual([
      'page.published',
      'page.updated',
      'page.taken_down',
      'page.published',
      'page.updated',
      'page.taken_down',
    ]);
    for (const [index, { input }] of h.audits.entries()) {
      expect(input.target?.type).toBe('page');
      expect(input.links?.refs?.[0]).toBe(`dork:page:${input.target?.id}`);
      expect(input.links?.refs?.includes('dork:chat:chat-juniper-1')).toBe(index < 3);
    }
    const everything = JSON.stringify(h.audits);
    for (const secret of [MAYA_KEY, SECRET_LINE, '<h1>Q3 deck</h1>', 'pages.example.invalid']) {
      expect(everything).not.toContain(secret);
    }
  });
});

/**
 * Sharing a page by password (Security's ruling, Dec 12): only this install's
 * key shares, only a person in the app ever receives a password, every change
 * leaves an audit row with no password in it, nothing shares while the
 * experiment is off, and a Cloud key from before the account could share is
 * replaced once, never in a loop. Against DorkOS Publish's own test service.
 * Made-up people: Maya owns the install, Juniper is her agent.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { publishExpectOf } from '@dork-labs/cloud-api';

import { logger } from '../../../lib/logger.js';
import { toolRefusalProblem } from '../../../routes/capability-refusals.js';
import { createPublishClient } from '../publish-client.js';
import type { TestPublishKey } from '../../../../../../packages/cloud-api/src/__tests__/support/publish-test-store.js';
import type { PublishingKeyEntry } from '../publishing-key.js';
import {
  AS_JUNIPER,
  AS_MAYA,
  AS_PROGRAM,
  DECK,
  MAYA_KEY,
  PUBLISH_ORIGIN,
  deckPort,
  ran,
  refused,
  usePageHarness,
  type PageHarness,
} from './page-fixtures.js';

let sharing = true;
/** The Cloud keys handed out, in order, and how many times Cloud was asked. */
let cloudKeys: string[] = [];
let cloudAsks = 0;
/** When set, the install holds a Cloud key instead of Maya's own. */
let cloudEntry: PublishingKeyEntry | undefined;

/** A key on Maya's account, as Cloud would mint one: `share` only when it says so. */
function cloudKey(value: string, share: boolean): TestPublishKey {
  return {
    value,
    id: value,
    accountId: 'acct_maya',
    label: value,
    abilities: [
      'pages:read',
      'pages:publish',
      'pages:narrow',
      ...(share ? ['pages:share' as const] : []),
    ],
  };
}

/** One ask of Cloud for a new key, which, as Cloud does, ends the key before it. */
async function askCloud(harness: PageHarness) {
  cloudAsks += 1;
  const key = cloudKeys.shift();
  if (!key) return undefined;
  const ended = harness.serviceKeys.findIndex((k) => k.value === cloudEntry?.key);
  if (ended >= 0) harness.serviceKeys.splice(ended, 1);
  cloudEntry = { source: 'cloud', key, apiOrigin: PUBLISH_ORIGIN };
  return { key, apiOrigin: PUBLISH_ORIGIN };
}

let asking: ReturnType<typeof askCloud> | undefined;
/** Every password DorkOS Publish's test service answered, whoever asked. */
let minted: string[] = [];
/** When set, the service fails every call that takes an entry off a page's list. */
let failListRemove = false;

/**
 * The test service's fetch, noting each password it answers.
 *
 * @param harness - The harness whose service answers.
 */
function notingPasswords(harness: PageHarness): typeof fetch {
  return async (input, init) => {
    if (failListRemove && String(input).endsWith('/list/remove')) {
      return new Response('{"code":"internal"}', { status: 500 });
    }
    const response = await harness.service.fetch(new Request(input, init));
    const body = await response.clone().text();
    for (const [, password] of body.matchAll(/"password":"([^"]+)"/g)) minted.push(password!);
    return response;
  };
}

const h: PageHarness = usePageHarness({
  copy: deckPort(() => ({ 'index.html': '<h1>Q3 deck</h1>' }), []),
  deps: (harness) => {
    harness.serviceKeys.push(cloudKey('made-up-cloud-old', false));
    return {
      sharingOn: () => sharing,
      fetch: notingPasswords(harness),
      keys: {
        read: async () => harness.key,
        readEntry: async () =>
          cloudEntry ?? (harness.key ? { source: 'person', key: harness.key } : undefined),
        set: async (key) => void (harness.key = key),
        clear: async () => void (harness.key = undefined),
      },
      cloudKey: {
        // Overlapping asks share one, as `cloud-publish-key.ts` makes them.
        fetch: () => (asking ??= askCloud(harness).finally(() => (asking = undefined))),
      },
    };
  },
});

beforeEach(() => {
  sharing = true;
  cloudKeys = [];
  cloudAsks = 0;
  cloudEntry = undefined;
  minted = [];
  failListRemove = false;
  h.build();
});

/** A page Juniper published, and its id. */
async function aPage(): Promise<string> {
  return String((await h.publish(AS_JUNIPER, DECK)).pageId);
}

describe('sharing a page by password', () => {
  it('gives the password to Maya in the app, once, and records the share without it', async () => {
    const pageId = await aPage();
    const shared = ran(await h.call('page.share_password', { pageId }, AS_MAYA));
    expect(typeof shared.password).toBe('string');
    expect(shared.page.waysIn).toEqual({ list: false, password: true, link: false });
    const row = h.audits.find((a) => a.input.action === 'page.shared')?.input;
    expect(row?.change).toEqual(
      expect.arrayContaining([{ field: 'turnReadOutsideWords', after: false }])
    );
    expect(JSON.stringify(h.audits)).not.toContain(String(shared.password));
  });

  it('never hands Juniper the password, and records her turn as marked when it was', async () => {
    const pageId = await aPage();
    h.readOutside = true;
    const shared = ran(await h.call('page.share_password', { pageId }, AS_JUNIPER));
    expect(shared.password).toBeUndefined();
    expect(shared.page.waysIn.password).toBe(true);
    const row = h.audits.find((a) => a.input.action === 'page.shared')?.input;
    expect(row?.change).toEqual(
      expect.arrayContaining([{ field: 'turnReadOutsideWords', after: true }])
    );
    expect(row?.links?.refs).toContain('dork:chat:chat-juniper-1');
  });

  it('makes a new password for Maya, refuses one while the password is off, and stops sharing', async () => {
    const pageId = await aPage();
    expect(refused(await h.call('page.new_password', { pageId }, AS_MAYA))).toMatchObject({
      code: 'PAGE_PASSWORD_STATE',
    });
    const first = ran(await h.call('page.share_password', { pageId }, AS_MAYA));
    const second = ran(await h.call('page.new_password', { pageId }, AS_MAYA));
    expect(second.password).not.toBe(first.password);
    expect(ran(await h.call('page.new_password', { pageId }, AS_JUNIPER)).password).toBeUndefined();

    const off = ran(await h.call('page.unshare', { pageId }, AS_JUNIPER));
    expect(off.page.waysIn).toEqual({ list: false, password: false, link: false });
    expect(h.audits.map((a) => a.input.action)).toEqual([
      'page.published',
      'page.shared',
      'page.password_changed',
      'page.password_changed',
      'page.unshared',
    ]);
    const everything = JSON.stringify(h.audits);
    for (const password of [first.password, second.password]) {
      expect(everything).not.toContain(String(password));
    }
  });

  it('never puts a password in a log, an agent’s answer, a refusal or a row', async () => {
    const pageId = await aPage();
    const seen: unknown[] = [];
    for (const level of ['info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => void seen.push(args));
    }
    // Maya's own answers carry her passwords; everything else is checked.
    ran(await h.call('page.share_password', { pageId }, AS_MAYA));
    seen.push(ran(await h.call('page.new_password', { pageId }, AS_JUNIPER)));
    ran(await h.call('page.new_password', { pageId }, AS_MAYA));
    seen.push(await h.call('page.share_password', { pageId }, AS_JUNIPER));
    seen.push(await h.call('page.share_password', { pageId }, AS_MAYA));
    seen.push(ran(await h.call('page.get', { pageId }, AS_JUNIPER)));
    h.readOutside = true;
    seen.push(ran(await h.call('page.new_password', { pageId }, AS_JUNIPER)));
    seen.push(ran(await h.call('page.unshare', { pageId }, AS_JUNIPER)));
    expect(minted).toHaveLength(4);
    const everything = JSON.stringify([seen, h.audits, h.logs]);
    for (const password of minted) expect(everything).not.toContain(password);
  });

  it('records the ways it did turn off when stopping sharing fails partway', async () => {
    const pageId = await aPage();
    ran(await h.call('page.share_password', { pageId }, AS_MAYA));
    // One person is on its list too, as another DorkOS Publish app may have put them.
    const { page } = await createPublishClient({
      baseUrl: PUBLISH_ORIGIN,
      key: MAYA_KEY,
      fetch: (input, init) => h.service.fetch(new Request(input, init)),
    }).getPage(pageId);
    const listed = await h.service.fetch(
      new Request(`${PUBLISH_ORIGIN}/v1/publish/pages/${pageId}/list`, {
        method: 'POST',
        headers: { authorization: `Bearer ${MAYA_KEY}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          add: { kind: 'address', value: 'ren@example.invalid' },
          expect: publishExpectOf(page),
        }),
      })
    );
    expect(listed.ok).toBe(true);
    failListRemove = true;
    expect(await h.call('page.unshare', { pageId }, AS_MAYA)).toMatchObject({ ok: false });
    const row = h.audits.find((a) => a.input.action === 'page.unshared')?.input;
    expect(row?.change).toContainEqual({
      field: 'waysIn',
      before: ['password', 'list'],
      after: ['list'],
    });
    expect(row?.summary).toBe('Partly stopped sharing “Q3 deck”: list still on');
  });

  it('stops sharing while the experiment is off: taking a share back always works', async () => {
    const pageId = await aPage();
    ran(await h.call('page.share_password', { pageId }, AS_MAYA));
    sharing = false;
    const answer = await h.call('page.unshare', { pageId }, AS_JUNIPER);
    expect(answer).not.toMatchObject({ payload: { code: 'PAGE_SHARING_OFF' } });
    expect(ran(answer).page.waysIn).toEqual({ list: false, password: false, link: false });
    // DorkOS Publish itself has the password off, not only the answer.
    const { page } = await createPublishClient({
      baseUrl: PUBLISH_ORIGIN,
      key: MAYA_KEY,
      fetch: (input, init) => h.service.fetch(new Request(input, init)),
    }).getPage(pageId);
    expect(page.waysIn.password).toBe(false);
    expect(h.audits.map((a) => a.input.action)).toEqual([
      'page.published',
      'page.shared',
      'page.unshared',
    ]);
    // A program still stops nothing.
    expect(refused(await h.call('page.unshare', { pageId }, AS_PROGRAM))).toMatchObject({
      code: 'PAGE_PROGRAM_CANNOT_PUBLISH',
    });
  });

  it('takes a page down while the experiment is off, as the refusal promises', async () => {
    const pageId = await aPage();
    sharing = false;
    const answer = await h.call('page.take_down', { pageId }, AS_MAYA);
    expect(answer).not.toMatchObject({ payload: { code: 'PAGE_SHARING_OFF' } });
    ran(answer);
    expect(refused(await h.call('page.get', { pageId }, AS_MAYA))).toMatchObject({
      code: 'PAGE_NOT_FOUND',
    });
    expect(h.audits.map((a) => a.input.action)).toEqual(['page.published', 'page.taken_down']);
  });

  it('shares nothing while the experiment is off, nor for a program', async () => {
    const pageId = await aPage();
    sharing = false;
    for (const id of ['page.share_password', 'page.new_password']) {
      const payload = refused(await h.call(id, { pageId }, AS_MAYA));
      expect(payload).toMatchObject({ code: 'PAGE_SHARING_OFF' });
      // Over HTTP the title names what is off, not the chat's program (QA, Dec 12).
      expect(toolRefusalProblem(payload)).toMatchObject({
        status: 501,
        code: 'sharing_off',
        title: 'Sharing pages is off.',
        detail:
          'It’s the Published pages experiment, in Settings → Advanced → Experiments. You can still unshare or take down pages.',
      });
    }
    sharing = true;
    expect(refused(await h.call('page.share_password', { pageId }, AS_PROGRAM))).toMatchObject({
      code: 'PAGE_PROGRAM_CANNOT_PUBLISH',
    });
    expect(h.audits.map((a) => a.input.action)).toEqual(['page.published']);
  });
});

describe('a Cloud key from before the account could share', () => {
  it('is replaced once, then the share goes through on the new key', async () => {
    const pageId = await aPage();
    cloudEntry = { source: 'cloud', key: 'made-up-cloud-old', apiOrigin: PUBLISH_ORIGIN };
    h.serviceKeys.push(cloudKey('made-up-cloud-new', true));
    cloudKeys = ['made-up-cloud-new'];
    const shared = ran(await h.call('page.share_password', { pageId }, AS_MAYA));
    expect(shared.page.waysIn.password).toBe(true);
    expect(cloudAsks).toBe(1);
  });

  it('is replaced once and no more when the new key still cannot share', async () => {
    const pageId = await aPage();
    cloudEntry = { source: 'cloud', key: 'made-up-cloud-old', apiOrigin: PUBLISH_ORIGIN };
    h.serviceKeys.push(cloudKey('made-up-cloud-still', false));
    cloudKeys = ['made-up-cloud-still', 'made-up-cloud-never'];
    expect(refused(await h.call('page.share_password', { pageId }, AS_MAYA))).toMatchObject({
      code: 'PUBLISHING_UNAVAILABLE',
      reason: 'key_lacks_ability',
    });
    expect(cloudAsks).toBe(1);
    // The next share does not end that key too: the account plainly can't share yet.
    expect(refused(await h.call('page.share_password', { pageId }, AS_MAYA))).toMatchObject({
      reason: 'key_lacks_ability',
    });
    expect(cloudAsks).toBe(1);
  });

  it('lets a publish in flight on the old key finish on the new one, asking Cloud once', async () => {
    const pageId = await aPage();
    cloudEntry = { source: 'cloud', key: 'made-up-cloud-old', apiOrigin: PUBLISH_ORIGIN };
    h.serviceKeys.push(cloudKey('made-up-cloud-new', true));
    cloudKeys = ['made-up-cloud-new', 'made-up-cloud-never'];
    const [published, shared, again] = await Promise.all([
      h.publish(AS_JUNIPER, DECK),
      h.call('page.share_password', { pageId }, AS_MAYA),
      h.call('page.share_password', { pageId }, AS_MAYA),
    ]);
    expect(published.pageId).not.toBe(pageId);
    // One share turns the password on; the other finds it on already.
    expect([shared, again].filter((a) => a.ok)).toHaveLength(1);
    expect(cloudAsks).toBe(1);
    expect(cloudEntry?.key).toBe('made-up-cloud-new');
  });
});

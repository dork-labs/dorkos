/**
 * Sharing a page by password (Security's ruling, Dec 12): only this install's
 * key shares, only a person in the app ever receives a password, every change
 * leaves an audit row with no password in it, nothing shares while the
 * setting is off, and a Cloud key from before the account could share is
 * replaced once, never in a loop. Against DorkOS Publish's own test service.
 * Made-up people: Maya owns the install, Juniper is her agent.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PUBLISH_SHARING_OFF, publishExpectOf } from '@dork-labs/cloud-api';

import { logger } from '../../../lib/logger.js';
import { toolRefusalProblem } from '../../../routes/capability-refusals.js';
import { CapabilityToolError } from '../../core/capabilities/capability-definition.js';
import { PublishServiceRefusal, createPublishClient } from '../publish-client.js';
import { serviceRefusal, sharingOff } from '../publishing-refusals.js';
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
 * When set, DorkOS Cloud has switched sharing off server-side: the service
 * answers `sharing_off` to every call that would widen who can open a page (a
 * password on, a new password, an entry added to the list), and lets the rest
 * through, as the switch must never stop a page from being unshared or taken down.
 */
let cloudSharingOff = false;
/** The calls the service answered `sharing_off` to, as `METHOD /path-end`. */
let sharingOffAnswers: string[] = [];

/** Whether a call to the service would widen who can open a page. */
async function widensSharing(request: Request): Promise<boolean> {
  if (request.method !== 'POST') return false;
  const path = new URL(request.url).pathname;
  if (path.endsWith('/password') || path.endsWith('/list')) return true;
  if (!path.endsWith('/ways')) return false;
  // `{ password: true, expect }` turns a way on; `false` turns one off.
  const body = (await request.clone().json()) as Record<string, unknown>;
  return Object.values(body).some((on) => on === true);
}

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
    const request = new Request(input, init);
    if (cloudSharingOff && (await widensSharing(request))) {
      sharingOffAnswers.push(`POST ${new URL(request.url).pathname.split('/').pop()}`);
      // The contract's answer, exactly: 501 `sharing_off` (PUBLISH_SHARING_OFF).
      return new Response(JSON.stringify(PUBLISH_SHARING_OFF), {
        status: PUBLISH_SHARING_OFF.status,
        headers: { 'content-type': 'application/problem+json' },
      });
    }
    const response = await harness.service.fetch(request);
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
  cloudSharingOff = false;
  sharingOffAnswers = [];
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

  it('stops sharing while Published pages is off: taking a share back always works', async () => {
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

  it('takes a page down while Published pages is off, as the refusal promises', async () => {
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

  it('shares nothing while Published pages is off, nor for a program', async () => {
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
          'Turn on Published pages in the Control Center. Unsharing and take-down still work.',
      });
    }
    sharing = true;
    expect(refused(await h.call('page.share_password', { pageId }, AS_PROGRAM))).toMatchObject({
      code: 'PAGE_PROGRAM_CANNOT_PUBLISH',
    });
    expect(h.audits.map((a) => a.input.action)).toEqual(['page.published', 'capability.denied']);
  });
});

describe('DorkOS Cloud switches sharing off server-side, with no app release', () => {
  /** The HTTP problem the app answers when DorkOS Publish switched sharing off. */
  const SHARING_OFF_IN_PUBLISH = {
    status: 501,
    code: 'sharing_off',
    title: 'Sharing pages is off.',
    detail: 'Sharing is switched off in DorkOS Publish. Unsharing and take-down still work.',
  } as const;

  it('says "Sharing pages is off." for a password on and a new password', async () => {
    // Purpose: fails if a Cloud switch-off reads as a broken key or a service error.
    const shared = await aPage();
    ran(await h.call('page.share_password', { pageId: shared }, AS_MAYA));
    const fresh = await aPage();
    cloudSharingOff = true;

    for (const [id, pageId] of [
      ['page.share_password', fresh],
      ['page.new_password', shared],
    ] as const) {
      const payload = refused(await h.call(id, { pageId }, AS_MAYA));
      expect(payload).toMatchObject({ code: 'PAGE_SHARING_OFF_IN_PUBLISH' });
      expect(toolRefusalProblem(payload)).toMatchObject(SHARING_OFF_IN_PUBLISH);
    }
    expect(sharingOffAnswers).toEqual(['POST ways', 'POST password']);
    // Nothing after the switch went into the record as shared.
    expect(h.audits.map((a) => a.input.action)).toEqual([
      'page.published',
      'page.shared',
      'page.published',
    ]);
  });

  it('says the same for any share write Cloud refuses, adding to a list included', () => {
    // Purpose: fails if the mapping depends on which share call Cloud refused.
    const mapped = serviceRefusal(new PublishServiceRefusal(501, 'sharing_off', {}));
    expect(mapped).toBeInstanceOf(CapabilityToolError);
    const payload = (mapped as CapabilityToolError).payload;
    expect(payload).toMatchObject({ code: 'PAGE_SHARING_OFF_IN_PUBLISH' });
    expect(toolRefusalProblem(payload)).toMatchObject(SHARING_OFF_IN_PUBLISH);
  });

  it('keeps the two details apart: this install off and DorkOS Publish off', () => {
    // Purpose: fails if one sharing-off detail is shown for the other case.
    const local = toolRefusalProblem(sharingOff().payload);
    const fromPublish = serviceRefusal(new PublishServiceRefusal(501, 'sharing_off', {}));
    const publish = toolRefusalProblem((fromPublish as CapabilityToolError).payload);
    expect(local).toMatchObject({ code: 'sharing_off', title: 'Sharing pages is off.' });
    expect(publish).toMatchObject(SHARING_OFF_IN_PUBLISH);
    expect(local.detail).not.toBe(publish.detail);
  });

  it('still lets a page stop sharing and come down, and never says sharing is off for either', async () => {
    // Purpose: fails if the switch could trap a page shared, or unshare/take-down mapped to it.
    const pageId = await aPage();
    ran(await h.call('page.share_password', { pageId }, AS_MAYA));
    cloudSharingOff = true;

    const off = ran(await h.call('page.unshare', { pageId }, AS_MAYA));
    expect(off.page.waysIn).toEqual({ list: false, password: false, link: false });
    ran(await h.call('page.take_down', { pageId }, AS_MAYA));
    expect(sharingOffAnswers).toEqual([]);
    expect(h.audits.map((a) => a.input.action)).toEqual([
      'page.published',
      'page.shared',
      'page.unshared',
      'page.taken_down',
    ]);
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

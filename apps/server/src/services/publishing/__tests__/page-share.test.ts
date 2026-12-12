/**
 * Sharing a page by password (Security's ruling, Dec 12): only this install's
 * key shares, only a person in the app ever receives a password, every change
 * leaves an audit row with no password in it, nothing shares while the
 * experiment is off, and a Cloud key from before the account could share is
 * replaced once, never in a loop. Against DorkOS Publish's own test service.
 * Made-up people: Maya owns the install, Juniper is her agent.
 */
import { beforeEach, describe, expect, it } from 'vitest';

import type { TestPublishKey } from '../../../../../../packages/cloud-api/src/__tests__/support/publish-test-store.js';
import type { PublishingKeyEntry } from '../publishing-key.js';
import {
  AS_JUNIPER,
  AS_MAYA,
  AS_PROGRAM,
  DECK,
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

const h: PageHarness = usePageHarness({
  copy: deckPort(() => ({ 'index.html': '<h1>Q3 deck</h1>' }), []),
  deps: (harness) => {
    harness.serviceKeys.push(cloudKey('made-up-cloud-old', false));
    return {
      sharingOn: () => sharing,
      keys: {
        read: async () => harness.key,
        readEntry: async () =>
          cloudEntry ?? (harness.key ? { source: 'person', key: harness.key } : undefined),
        set: async (key) => void (harness.key = key),
        clear: async () => void (harness.key = undefined),
      },
      cloudKey: {
        fetch: async () => {
          cloudAsks += 1;
          const key = cloudKeys.shift();
          if (!key) return undefined;
          cloudEntry = { source: 'cloud', key, apiOrigin: PUBLISH_ORIGIN };
          return { key, apiOrigin: PUBLISH_ORIGIN };
        },
      },
    };
  },
});

beforeEach(() => {
  sharing = true;
  cloudKeys = [];
  cloudAsks = 0;
  cloudEntry = undefined;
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

  it('shares nothing while the experiment is off, nor for a program', async () => {
    const pageId = await aPage();
    sharing = false;
    expect(refused(await h.call('page.share_password', { pageId }, AS_MAYA))).toMatchObject({
      code: 'PAGE_SHARING_OFF',
    });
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
  });
});

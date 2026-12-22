/**
 * Adding someone to a published page's list (DOR-5714), against DorkOS
 * Publish's own test service: one address or one domain, sent with the page
 * as last read; each refusal in a person's words; the row naming no address.
 * Made-up people: Maya owns the install, Juniper is her agent, Robin is a friend.
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { PUBLISH_SHARING_OFF, publishExpectOf } from '@dork-labs/cloud-api';

import { toolRefusalProblem } from '../../../routes/capability-refusals.js';
import { matchNetworkRefusedRoute } from '../../core/auth/sessions/network-level.js';
import { HELD_IN_A_MARKED_TURN } from '../../core/capabilities/marked-turn-holds.js';
import { createPublishClient } from '../publish-client.js';
import {
  AS_JUNIPER,
  AS_MAYA,
  DECK,
  MAYA_KEY,
  PUBLISH_ORIGIN,
  deckPort,
  ran,
  refused,
  usePageHarness,
  type PageHarness,
} from './page-fixtures.js';

const ROBIN = { kind: 'address', value: 'Robin@Acme.example' } as const;
const ACME = { kind: 'domain', value: 'acme.example' } as const;

let sharing = true;
/** How many list adds find the page changed by someone else just before they land. */
let changesBeforeAdd = 0;
/** When set, DorkOS Cloud has switched sharing off: a list add answers 501. */
let cloudSharingOff = false;

/** Someone else turns the page's password on or off, straight on the service. */
async function changeUnderneath(harness: PageHarness, pageId: string): Promise<void> {
  const client = createPublishClient({
    baseUrl: PUBLISH_ORIGIN,
    key: MAYA_KEY,
    fetch: (input, init) => harness.service.fetch(new Request(input, init)),
  });
  const { page } = await client.getPage(pageId);
  await client.setWays(pageId, { password: !page.waysIn.password }, publishExpectOf(page));
}

/** The test service's fetch, with the outside events a test can switch on. */
function service(harness: PageHarness): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.pathname.endsWith('/list')) {
      if (cloudSharingOff) {
        return new Response(JSON.stringify(PUBLISH_SHARING_OFF), { status: 501 });
      }
      if (changesBeforeAdd > 0) {
        changesBeforeAdd -= 1;
        await changeUnderneath(harness, url.pathname.split('/').at(-2)!);
      }
    }
    return harness.service.fetch(request);
  };
}

const h: PageHarness = usePageHarness({
  copy: deckPort(() => ({ 'index.html': '<h1>Q3 deck</h1>' }), []),
  deps: (harness) => ({ sharingOn: () => sharing, fetch: service(harness) }),
});

beforeEach(() => {
  sharing = true;
  changesBeforeAdd = 0;
  cloudSharingOff = false;
  h.build();
});

/** A page Juniper published, and its id. */
async function aPage(): Promise<string> {
  return String((await h.publish(AS_JUNIPER, DECK)).pageId);
}

describe('adding someone to a page`s list', () => {
  it('adds one address as the service keeps it, and the row names no address', async () => {
    const pageId = await aPage();
    const added = ran(await h.call('page.list_add', { pageId, add: ROBIN }, AS_JUNIPER));
    expect(added.added).toEqual({ kind: 'address', value: 'robin@acme.example' });
    expect(added.notice).toBeUndefined();
    expect(added.page.waysIn).toEqual({ list: true, password: false, link: false });
    // The rest of the list goes to a person only, never in an agent's answer.
    expect(added.page.list).toBeUndefined();
    expect(ran(await h.call('page.get', { pageId }, AS_MAYA)).list).toEqual([
      { kind: 'address', value: 'robin@acme.example' },
    ]);
    const row = h.audits.find((a) => a.input.action === 'page.shared')?.input;
    expect(row?.change).toEqual([
      { field: 'list', after: '+1 address' },
      { field: 'turnReadOutsideWords', after: false },
    ]);
    expect(JSON.stringify(h.audits).toLowerCase()).not.toContain('robin');
  });

  it('adds a whole domain with the service`s notice', async () => {
    const pageId = await aPage();
    const added = ran(await h.call('page.list_add', { pageId, add: ACME }, AS_MAYA));
    expect(added).toMatchObject({ added: ACME, notice: 'anyone_at_domain' });
  });

  it('records nothing for an entry already on the list', async () => {
    const pageId = await aPage();
    ran(await h.call('page.list_add', { pageId, add: ACME }, AS_MAYA));
    const again = ran(await h.call('page.list_add', { pageId, add: ACME }, AS_MAYA));
    expect(again.added).toEqual(ACME);
    expect(h.audits.filter((a) => a.input.action === 'page.shared')).toHaveLength(1);
  });

  it('reads the page again and sends once more when it changed meanwhile, but not twice', async () => {
    const pageId = await aPage();
    changesBeforeAdd = 1;
    expect(
      ran(await h.call('page.list_add', { pageId, add: ACME }, AS_MAYA)).page.waysIn.list
    ).toBe(true);
    const other = await aPage();
    changesBeforeAdd = 2;
    const twice = refused(await h.call('page.list_add', { pageId: other, add: ACME }, AS_MAYA));
    expect(toolRefusalProblem(twice)).toMatchObject({ code: 'page_changed' });
  });
});

describe('the refusals, in a person`s words', () => {
  it('refuses while Published pages is off, and asks nothing of DorkOS Publish', async () => {
    const pageId = await aPage();
    sharing = false;
    const payload = refused(await h.call('page.list_add', { pageId, add: ROBIN }, AS_MAYA));
    expect(toolRefusalProblem(payload)).toMatchObject({ status: 501, code: 'sharing_off' });
  });

  it('answers sharing_off from DorkOS Publish', async () => {
    const pageId = await aPage();
    cloudSharingOff = true;
    const payload = refused(await h.call('page.list_add', { pageId, add: ROBIN }, AS_MAYA));
    expect(payload).toMatchObject({ code: 'PAGE_SHARING_OFF_IN_PUBLISH' });
  });

  it('says a key without pages:share can`t share', async () => {
    const share = h.serviceKeys[0]!.abilities as string[];
    share.splice(share.indexOf('pages:share'), 1);
    const pageId = await aPage();
    const payload = refused(await h.call('page.list_add', { pageId, add: ROBIN }, AS_MAYA));
    expect(payload).toMatchObject({ reason: 'key_lacks_ability' });
  });

  it.each([
    ['mail.example', 'That’s a public email service. Add one address there instead.'],
    ['co.uk', 'That’s a whole web ending, not one domain. Name the domain itself.'],
    ['pages.example.invalid', 'That domain can’t go on a list. Add one address there instead.'],
    ['not a domain', 'That isn’t an email address or a domain. Check it, then try again.'],
  ])('refuses the domain %s plainly', async (value, detail) => {
    const pageId = await aPage();
    const add = { kind: 'domain', value };
    const payload = refused(await h.call('page.list_add', { pageId, add }, AS_MAYA));
    expect(toolRefusalProblem(payload)).toMatchObject({ code: 'invalid_request', detail });
  });

  it('says a full list is full, and a list with all its domains says so', async () => {
    h.build({ limits: { listEntries: 2, listDomains: 1 } });
    const pageId = await aPage();
    ran(await h.call('page.list_add', { pageId, add: ACME }, AS_MAYA));
    const other = { kind: 'domain', value: 'other.example' };
    const domains = refused(await h.call('page.list_add', { pageId, add: other }, AS_MAYA));
    expect(toolRefusalProblem(domains)).toMatchObject({
      code: 'publish_limit',
      detail: 'This page has all the domains it can hold. Add single addresses instead.',
      limit: 'list_domains',
    });
    ran(await h.call('page.list_add', { pageId, add: ROBIN }, AS_MAYA));
    const sam = { kind: 'address', value: 'sam@other.example' };
    const full = refused(await h.call('page.list_add', { pageId, add: sam }, AS_MAYA));
    expect(toolRefusalProblem(full)).toMatchObject({
      code: 'publish_limit',
      detail: 'This page’s list is full. Nobody more can be added.',
      limit: 'list_entries',
    });
  });
});

describe('who may add to a list', () => {
  it('asks a person first in a turn that read outside words', () => {
    expect(HELD_IN_A_MARKED_TURN.has('page.list_add')).toBe(true);
  });

  it('is refused to a network sign-in', () => {
    expect(matchNetworkRefusedRoute('POST', ['/api/pages/p1/list-entries'], false)?.surface).toBe(
      'publishing'
    );
  });
});

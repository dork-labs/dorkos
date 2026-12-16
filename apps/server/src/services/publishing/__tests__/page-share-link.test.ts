/**
 * Publish MVP step 5 (DOR-4843, DOR-5415), against DorkOS Publish's own test
 * service at the 0.153.3 contract: sharing a page by its link and turning the
 * link off again, each refusal in a person's words, a shared page updated, and
 * the open log. Made-up people: Maya owns the install, Juniper is her agent.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';

import { PUBLISH_SHARING_OFF, publishExpectOf } from '@dork-labs/cloud-api';
import { PageOpensOutputSchema } from '@dorkos/shared/publishing-schemas';

import { toolRefusalProblem } from '../../../routes/capability-refusals.js';
import { personCaller } from '../../core/capabilities/trusted-caller.js';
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
  type Fields,
  type PageHarness,
} from './page-fixtures.js';

const FIXTURES = path.resolve(
  import.meta.dirname,
  '../../../../../../packages/cloud-api/fixtures/v1/publish'
);

let sharing = true;
let deckText = '<h1>Q3 deck</h1>';
/** How many `ways` calls find the page changed by someone else just before they land. */
let changesBeforeWays = 0;
/** When set, DorkOS Cloud has switched sharing off: every widening call answers 501. */
let cloudSharingOff = false;
/** When set, the open log the service answers. */
let openLog: unknown;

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

/** The test service's fetch, with the step's three outside events a test can switch on. */
function service(harness: PageHarness): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (openLog !== undefined && url.pathname.endsWith('/opens')) {
      return new Response(JSON.stringify(openLog), { status: 200 });
    }
    // A way turned on, at the body's top level (its `expect` names ways too), or a commit.
    const body: Record<string, unknown> = url.pathname.endsWith('/ways')
      ? ((await request.clone().json()) as Record<string, unknown>)
      : {};
    const widens = body.link === true || body.password === true || url.pathname.endsWith('/commit');
    if (cloudSharingOff && widens) {
      return new Response(JSON.stringify(PUBLISH_SHARING_OFF), { status: 501 });
    }
    if (changesBeforeWays > 0 && url.pathname.endsWith('/ways')) {
      changesBeforeWays -= 1;
      await changeUnderneath(harness, url.pathname.split('/').at(-2)!);
    }
    return harness.service.fetch(request);
  };
}

const h: PageHarness = usePageHarness({
  copy: deckPort(() => ({ 'index.html': deckText }), []),
  deps: (harness) => ({ sharingOn: () => sharing, fetch: service(harness) }),
});

beforeEach(() => {
  sharing = true;
  deckText = '<h1>Q3 deck</h1>';
  changesBeforeWays = 0;
  cloudSharingOff = false;
  openLog = undefined;
  h.build();
});

/** A page Juniper published, and its id. */
async function aPage(): Promise<string> {
  return String((await h.publish(AS_JUNIPER, DECK)).pageId);
}

/** The problem a door would answer for a refusal. */
function problemOf(payload: Fields) {
  return toolRefusalProblem(payload);
}

describe('sharing a page by its link', () => {
  it('turns the link on, turns the password off, and records both without a secret', async () => {
    const pageId = await aPage();
    ran(await h.call('page.share_password', { pageId }, AS_MAYA));
    const shared = ran(await h.call('page.share_link', { pageId }, AS_JUNIPER));
    expect(shared.page.waysIn).toEqual({ list: false, password: false, link: true });
    expect(shared.password).toBeUndefined();
    const row = h.audits.filter((a) => a.input.action === 'page.shared').at(-1)?.input;
    expect(row?.change).toEqual(
      expect.arrayContaining([
        { field: 'link', before: 'off', after: 'on' },
        { field: 'password', before: 'on', after: 'off' },
      ])
    );
  });

  it('refuses a link already on, and page_unshare turns it off again', async () => {
    const pageId = await aPage();
    ran(await h.call('page.share_link', { pageId }, AS_MAYA));
    const again = refused(await h.call('page.share_link', { pageId }, AS_MAYA));
    expect(again).toMatchObject({ code: 'PAGE_PASSWORD_STATE' });
    const off = ran(await h.call('page.unshare', { pageId }, AS_JUNIPER));
    expect(off.page.waysIn).toEqual({ list: false, password: false, link: false });
  });

  it('reads the page again and sends once more when it changed meanwhile, but not twice', async () => {
    const pageId = await aPage();
    changesBeforeWays = 1;
    expect(ran(await h.call('page.share_link', { pageId }, AS_MAYA)).page.waysIn.link).toBe(true);
    const other = await aPage();
    changesBeforeWays = 2;
    const twice = refused(await h.call('page.share_link', { pageId: other }, AS_MAYA));
    expect(twice).toMatchObject({ code: 'PAGE_CHANGED' });
    expect(problemOf(twice)).toMatchObject({ code: 'page_changed' });
  });
});

describe('the refusals, in a person`s words', () => {
  it('says plainly that sharing by link isn`t available yet, and changes nothing', async () => {
    h.build({ linkAvailable: false });
    const pageId = await aPage();
    const payload = refused(await h.call('page.share_link', { pageId }, AS_MAYA));
    expect(problemOf(payload)).toMatchObject({
      status: 501,
      code: 'link_not_available',
      detail: 'Sharing by link isn’t available yet. A password still works.',
    });
    const { page } = ran(await h.call('page.get', { pageId }, AS_MAYA));
    expect(page.waysIn.link).toBe(false);
  });

  it('answers sharing_off from DorkOS Publish, and still lets the link come off', async () => {
    const pageId = await aPage();
    ran(await h.call('page.share_link', { pageId }, AS_MAYA));
    const other = await aPage();
    cloudSharingOff = true;
    const payload = refused(await h.call('page.share_link', { pageId: other }, AS_MAYA));
    expect(problemOf(payload)).toMatchObject({ status: 501, code: 'sharing_off' });
    expect(ran(await h.call('page.unshare', { pageId }, AS_MAYA)).page.waysIn.link).toBe(false);
  });

  it('says a key without pages:share can`t share, and keeps it the key_lacks_ability reason', async () => {
    const share = h.serviceKeys[0]!.abilities as string[];
    share.splice(share.indexOf('pages:share'), 1);
    const pageId = await aPage();
    const payload = refused(await h.call('page.share_link', { pageId }, AS_MAYA));
    expect(payload).toMatchObject({
      reason: 'key_lacks_ability',
      error: 'Your DorkOS Publish key can’t share pages, or update one that’s shared.',
    });
  });
});

describe('updating a shared page', () => {
  it('saves a new version everyone with the link sees', async () => {
    const pageId = await aPage();
    ran(await h.call('page.share_link', { pageId }, AS_MAYA));
    deckText = '<h1>Q3 deck, take 2</h1>';
    const updated = ran(await h.update(pageId as unknown as Fields, AS_JUNIPER));
    expect(updated).toMatchObject({ version: 2, shown: true });
  });

  it('refuses while Published pages is off, or DorkOS Publish answers sharing_off, and saves nothing', async () => {
    const pageId = await aPage();
    ran(await h.call('page.share_link', { pageId }, AS_MAYA));
    deckText = '<h1>Q3 deck, take 2</h1>';
    sharing = false;
    expect(refused(await h.update(pageId as unknown as Fields, AS_JUNIPER))).toMatchObject({
      code: 'PAGE_SHARING_OFF',
    });
    sharing = true;
    cloudSharingOff = true;
    expect(refused(await h.update(pageId as unknown as Fields, AS_JUNIPER))).toMatchObject({
      code: 'PAGE_SHARING_OFF_IN_PUBLISH',
    });
    const { page } = ran(await h.call('page.get', { pageId }, AS_MAYA));
    expect(page.newestVersion).toBe(1);
  });
});

describe('who may update a shared page', () => {
  it('holds an update from a turn that read outside words, and from the remote MCP', async () => {
    const pageId = await aPage();
    ran(await h.call('page.share_link', { pageId }, AS_MAYA));
    deckText = '<h1>Q3 deck, swapped</h1>';
    h.readOutside = true;
    expect(refused(await h.update(pageId as unknown as Fields, AS_JUNIPER))).toMatchObject({
      code: 'PAGE_SHARED_UPDATE_HELD',
    });
    h.readOutside = false;
    const remote = { ...AS_JUNIPER, mcpServer: 'external' };
    expect(refused(await h.update(pageId as unknown as Fields, remote))).toMatchObject({
      code: 'PAGE_SHARED_UPDATE_HELD',
    });
    const { page } = ran(await h.call('page.get', { pageId }, AS_MAYA));
    expect(page.newestVersion).toBe(1);
  });

  it('still lets that turn update a page only its owner can open', async () => {
    const pageId = await aPage();
    deckText = '<h1>Q3 deck, take 2</h1>';
    h.readOutside = true;
    expect(ran(await h.update(pageId as unknown as Fields, AS_JUNIPER))).toMatchObject({
      version: 2,
    });
  });
});

describe('a page`s list', () => {
  it('goes to Maya in the app, never to Juniper', async () => {
    const pageId = await aPage();
    expect(ran(await h.call('page.get', { pageId }, AS_MAYA)).list).toEqual([]);
    expect(ran(await h.call('page.get', { pageId }, AS_JUNIPER)).list).toBeUndefined();
    const listed = ran(await h.call('page.list', {}, AS_MAYA)).items as unknown as Fields[];
    expect(listed.every((row) => row.list === undefined)).toBe(true);
  });
});

/** Maya at the app, with the person proof a person-only door checks. */
const AS_MAYA_IN_APP = {
  ...AS_MAYA,
  person: personCaller({
    agentIdentityPresented: false,
    approvalTokenPresented: false,
    authorizationPresented: false,
    loginEnabled: () => false,
  }),
};

describe('the open log', () => {
  it('answers the 0.153.3 open log as it reads, link and password openers unnamed', async () => {
    const pageId = await aPage();
    for (const name of ['open-log.json', 'open-log-link.json']) {
      openLog = JSON.parse(readFileSync(path.join(FIXTURES, name), 'utf8'));
      const log = ran(await h.call('page.opens', { pageId }, AS_MAYA_IN_APP));
      expect(PageOpensOutputSchema.parse(log)).toEqual(openLog);
    }
    openLog = { items: [{ at: '2026-01-02T12:00:00Z', way: 'a_later_way' }], nextCursor: null };
    const later = ran(await h.call('page.opens', { pageId }, AS_MAYA_IN_APP));
    expect(later.items).toEqual([{ at: '2026-01-02T12:00:00Z', way: 'unrecognised' }]);
  });

  it('names list openers to a person only: an agent is refused', async () => {
    const pageId = await aPage();
    expect(refused(await h.call('page.opens', { pageId }, AS_JUNIPER))).toMatchObject({
      code: 'PERSON_ONLY',
    });
  });

  it('is empty for a page with no opens', async () => {
    const pageId = await aPage();
    expect(ran(await h.call('page.opens', { pageId }, AS_MAYA_IN_APP))).toEqual({
      items: [],
      nextCursor: null,
    });
  });
});

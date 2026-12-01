/**
 * DorkOS Publish (`publish.ts`): who may open a page and what they see, against
 * the in-memory test service. The client checks no refusal carries a secret.
 */
import { beforeEach, describe, expect, it } from 'vitest';

import * as api from '../index.js';
import { publishClient } from './support/publish-client.js';

let client: ReturnType<typeof publishClient>;
beforeEach(() => {
  client = publishClient();
});

const ways = (key: string, page: api.PublishPage, w: { password?: boolean; link?: boolean }) =>
  client.setWays(key, page, w);
const add = (key: string, page: api.PublishPage, kind: 'address' | 'domain', value: string) =>
  client.call(key, 'POST', api.v1Path.publishPageList(page.id), {
    add: { kind, value },
    expect: api.publishExpectOf(page),
  });

describe('ways in', () => {
  it('turning the password on answers it once and starts a new generation', async () => {
    const page = await client.newPage();
    const res = api.PublishSetWaysResponseSchema.parse(
      (await ways('key-owner', page, { password: true })).data
    );
    expect(res.password).toEqual(expect.any(String));
    expect([res.page.waysIn.password, res.page.passwordGeneration]).toEqual([true, 1]);
    const detail = await client.call('key-owner', 'GET', api.v1Path.publishPage(page.id));
    expect(detail.text).not.toContain(res.password!);
  });

  it('turning link on clears the password and says so; the list is kept and ignored', async () => {
    let page = await client.newPage();
    page = (await add('key-owner', page, 'address', 'sam@example.org')).data.page;
    page = (await ways('key-owner', page, { password: true })).data.page;
    expect(page.waysIn).toEqual({ list: true, password: true, link: false });
    const on = api.PublishSetWaysResponseSchema.parse(
      (await ways('key-owner', page, { link: true })).data
    );
    expect(on.passwordCleared).toBe(true);
    expect(on.page.waysIn).toEqual({ list: false, password: false, link: true });
    expect(on.page.list).toEqual([{ kind: 'address', value: 'sam@example.org' }]);
    const off = api.PublishSetWaysResponseSchema.parse(
      (await ways('key-owner', on.page, { link: false })).data
    );
    expect(off.page.waysIn).toEqual({ list: true, password: false, link: false });
    expect(off.passwordCleared).toBeUndefined();
  });

  it('takes exactly one way a call, and refuses a password while one or link is on', async () => {
    let page = await client.newPage();
    const reason = async (w: object) => (await ways('key-owner', page, w)).data.reason;
    expect(await reason({ password: true, link: true })).toBe('one_way_per_call');
    expect(await reason({})).toBe('one_way_per_call');
    page = (await ways('key-owner', page, { password: true })).data.page;
    expect(await reason({ password: true })).toBe('password_on');
    page = (await ways('key-owner', page, { link: true })).data.page;
    expect(await reason({ password: true })).toBe('link_on');
  });

  it('on needs share, off needs narrow, and off when already off answers the page', async () => {
    let page = await client.newPage();
    const idle = await ways('key-narrow', page, { link: false });
    expect(api.PublishSetWaysResponseSchema.parse(idle.data).page.waysIn).toEqual(page.waysIn);
    expect((await ways('key-agent', page, { link: true })).data.missingAbility).toBe('pages:share');
    page = (await ways('key-owner', page, { link: true })).data.page;
    expect((await ways('key-agent', page, { link: false })).data.missingAbility).toBe(
      'pages:narrow'
    );
    expect((await ways('key-narrow', page, { link: false })).status).toBe(200);
  });

  it('a new password needs share, even from a key that may narrow', async () => {
    let page = await client.newPage();
    const path = api.v1Path.publishPagePassword(page.id);
    expect(
      (await client.call('key-owner', 'POST', path, { expect: api.publishExpectOf(page) })).data
        .reason
    ).toBe('password_off');
    page = (await ways('key-owner', page, { password: true })).data.page;
    const narrow = await client.call('key-narrow', 'POST', path, {
      expect: api.publishExpectOf(page),
    });
    expect(narrow.data.missingAbility).toBe('pages:share');
    const res = api.PublishNewPasswordResponseSchema.parse(
      (await client.call('key-owner', 'POST', path, { expect: api.publishExpectOf(page) })).data
    );
    expect(res.page.passwordGeneration).toBe(2);
    expect((await ways('key-narrow', res.page, { password: false })).status).toBe(200);
  });
});

describe('the list', () => {
  it('a domain entry carries a notice that anyone at it can get in', async () => {
    const page = await client.newPage();
    const res = api.PublishListAddResponseSchema.parse(
      (await add('key-owner', page, 'domain', 'example.co')).data
    );
    expect([res.notice, res.page.waysIn.list]).toEqual(['anyone_at_domain', true]);
    const address = await add('key-owner', res.page, 'address', 'kai@example.org');
    expect(api.PublishListAddResponseSchema.parse(address.data).notice).toBeUndefined();
  });

  it('refuses public suffixes, public mail providers and the service`s own domains', async () => {
    const page = await client.newPage();
    for (const [domain, reason] of [
      ['co.uk', 'public_suffix'],
      ['mail.example', 'public_mail_provider'],
      ['pages.example.invalid', 'domain_refused'],
      ['@example.co', 'entry_invalid'],
    ]) {
      expect((await add('key-owner', page, 'domain', domain!)).data.reason, domain).toBe(reason);
    }
  });

  it('a full list says which stated limit it met', async () => {
    client = publishClient({ limits: { listEntries: 3, listDomains: 1 } });
    let page = await client.newPage();
    page = (await add('key-owner', page, 'domain', 'one.example.co')).data.page;
    expect((await add('key-owner', page, 'domain', 'two.example.co')).data).toMatchObject({
      code: 'publish_limit',
      limit: 'list_domains',
      max: 1,
    });
    page = (await add('key-owner', page, 'address', 'a@example.org')).data.page;
    page = (await add('key-owner', page, 'address', 'b@example.org')).data.page;
    expect((await add('key-owner', page, 'address', 'c@example.org')).data).toMatchObject({
      limit: 'list_entries',
      max: 3,
    });
  });

  it('every add needs share; every remove needs narrow and says what still lets them in', async () => {
    let page = await client.newPage();
    expect((await add('key-agent', page, 'address', 'a@example.org')).data.missingAbility).toBe(
      'pages:share'
    );
    page = (await add('key-owner', page, 'domain', 'example.org')).data.page;
    page = (await add('key-owner', page, 'address', 'a@example.org')).data.page;
    const path = api.v1Path.publishPageListRemove(page.id);
    const body = {
      remove: { kind: 'address', value: 'a@example.org' },
      expect: api.publishExpectOf(page),
    };
    expect((await client.call('key-agent', 'POST', path, body)).data.missingAbility).toBe(
      'pages:narrow'
    );
    const res = api.PublishListRemoveResponseSchema.parse(
      (await client.call('key-narrow', 'POST', path, body)).data
    );
    expect(res.stillLetInBy).toEqual({ kind: 'domain', value: 'example.org' });
  });
});

describe('what is shown', () => {
  const pin = (key: string, page: api.PublishPage, version: number) =>
    client.call(key, 'POST', api.v1Path.publishPagePin(page.id), {
      version,
      expect: api.publishExpectOf(page),
    });

  it('an update needs share only when a way is in force and the shown digest changes', async () => {
    let page = await client.newPage();
    const update = (html: string) => client.publish('key-agent', { 'index.html': html }, { page });
    page = api.PublishCommitResponseSchema.parse((await update('v2')).data).page; // private
    page = (await ways('key-owner', page, { link: true })).data.page;
    expect((await update('v3')).data.missingAbility).toBe('pages:share'); // open, unpinned
    page = (await pin('key-agent', page, 2)).data.page;
    const pinned = await update('v3'); // open, pinned
    expect([pinned.status, pinned.data.page.shownVersion]).toEqual([200, 2]);
  });

  it('pin and unpin follow the same rule, and unpin is never a narrowing', async () => {
    let page = await client.newPage();
    page = (await client.publish('key-owner', { 'index.html': 'v2' }, { page })).data.page;
    page = (await ways('key-owner', page, { link: true })).data.page;
    expect((await pin('key-agent', page, 1)).data.missingAbility).toBe('pages:share');
    expect((await pin('key-agent', page, 2)).status).toBe(200); // the shown digest stays
    page = (await pin('key-owner', await client.read(page), 1)).data.page;
    const unpin = (key: string) =>
      client.call(key, 'POST', api.v1Path.publishPageUnpin(page.id), {
        expect: api.publishExpectOf(page),
      });
    expect((await unpin('key-narrow')).data.missingAbility).toBe('pages:publish');
    expect((await unpin('key-agent')).data.missingAbility).toBe('pages:share');
    expect((await unpin('key-owner')).data.page.pinnedVersion).toBeNull();
  });

  it('a page taken down, or another account`s, answers as one that never was', async () => {
    const page = await client.newPage();
    const get = (key: string, id: string) => client.call(key, 'GET', api.v1Path.publishPage(id));
    expect((await get('key-other', page.id)).text).toBe((await get('key-other', 'pg_9')).text);
    const path = api.v1Path.publishPage(page.id);
    const del = await client.call('key-narrow', 'DELETE', path, {
      expect: api.publishExpectOf(page),
    });
    expect(del.status).toBe(204);
    const gone = await get('key-owner', page.id);
    expect([gone.status, gone.text]).toEqual([404, (await get('key-owner', 'pg_9')).text]);
  });
});

describe('widening requests', () => {
  const ask = (page: api.PublishPage, call: object, id = page.id) =>
    client.call('key-agent', 'POST', api.v1Path.publishPageWideningRequests(id), { call });
  const state = async (requestId: string) =>
    client.call('key-agent', 'GET', api.v1Path.publishWideningRequest(requestId));
  const linkOn = (page: api.PublishPage) => ({
    kind: 'ways',
    body: { link: true, expect: api.publishExpectOf(page) },
  });

  it('with no sign-in, answers approval_unavailable alike for every page id, before any lookup', async () => {
    const page = await client.newPage();
    const real = await ask(page, linkOn(page));
    expect([real.status, real.data.code]).toEqual([409, 'approval_unavailable']);
    expect((await ask(page, linkOn(page), 'pg_9')).text).toBe(real.text);
    expect((await ask(page, {}, 'pg_9')).text).toBe(real.text);
  });

  it('is bound to the exact call and the page as it was; a person`s yes applies it', async () => {
    client = publishClient({ approval: true });
    const page = await client.newPage();
    const res = await ask(page, linkOn(page));
    expect(res.status).toBe(202);
    const made = api.PublishWideningRequestResponseSchema.parse(res.data);
    client.service.decide(made.requestId, 'approved');
    expect(api.PublishWideningStateSchema.parse((await state(made.requestId)).data).state).toBe(
      'approved'
    );
    expect((await client.read(page)).waysIn.link).toBe(true);
  });

  it('a page that moved before the yes is not changed', async () => {
    client = publishClient({ approval: true });
    const page = await client.newPage();
    const made = (await ask(page, linkOn(page))).data;
    await ways('key-owner', page, { password: true });
    client.service.decide(made.requestId, 'approved');
    expect((await state(made.requestId)).data.state).toBe('page_changed');
    expect((await client.read(page)).waysIn.link).toBe(false);
  });

  it('a password made on approval is shown only to the approver, never in the state', async () => {
    client = publishClient({ approval: true });
    let page = await client.newPage();
    page = (await ways('key-owner', page, { password: true })).data.page;
    const made = (
      await ask(page, { kind: 'new_password', body: { expect: api.publishExpectOf(page) } })
    ).data;
    const { password } = client.service.decide(made.requestId, 'approved');
    expect(password).toEqual(expect.any(String));
    const after = await state(made.requestId);
    expect(after.text).not.toContain(password!);
    expect(Object.keys(after.data).sort()).toEqual(['decidedAt', 'requestId', 'state']);
  });
});

describe('who learns a page exists', () => {
  it('refuses alike for its own, another account`s and a missing page, either way round', async () => {
    const own = await client.newPage();
    const theirs = (await client.publish('key-other', { 'index.html': 'x' }, { title: 'T' })).data;
    const seen = api.publishExpectOf(own);
    const calls: [string, (id: string) => string, string, object][] = [
      ['POST', api.v1Path.publishPageWays, 'key-agent', { link: true, expect: seen }],
      [
        'POST',
        api.v1Path.publishPageList,
        'key-agent',
        { add: { kind: 'domain', value: 'a.co' }, expect: seen },
      ],
      ['POST', api.v1Path.publishPagePin, 'key-narrow', { version: 1, expect: seen }],
      ['DELETE', api.v1Path.publishPage, 'key-agent', { expect: seen }],
    ];
    for (const [method, path, lacking, body] of calls) {
      const answer = async (key: string, id: string) => {
        const { status, text, headers } = await client.call(key, method, path(id), body);
        const kept = ['content-type', 'cache-control'].map((h) => headers.get(h));
        return JSON.stringify([status, text, kept]);
      };
      const refused = await answer(lacking, own.id);
      expect(await answer(lacking, theirs.page.id)).toBe(refused);
      expect(await answer(lacking, 'pg_9')).toBe(refused);
      expect(await answer('key-owner', theirs.page.id)).toBe(await answer('key-owner', 'pg_9'));
    }
  });
});

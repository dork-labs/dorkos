import { afterEach, describe, expect, it, vi } from 'vitest';

import { createPageMethods } from '../page-methods';
import { answer, firstRequest } from './request-stub';

/** The desktop app's server: its window and its server sit on two origins. */
const SERVER = 'http://127.0.0.1:4242/api';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createPageView', () => {
  it('asks page.view_token and answers the copy’s address on the server’s origin', async () => {
    const methods = createPageMethods(SERVER);
    const fetchMock = answer({ url: '/api/page-views/tok.sig/', matchesPublished: false });
    expect(await methods.createPageView('pg 1')).toEqual({
      url: 'http://127.0.0.1:4242/api/page-views/tok.sig/',
      matchesPublished: false,
    });
    expect(firstRequest(fetchMock)).toMatchObject({
      url: 'http://127.0.0.1:4242/api/pages/pg%201/view-token',
      method: 'POST',
    });
  });

  it('throws an answer off the server’s own origin', async () => {
    answer({ url: 'https://elsewhere.example/api/page-views/tok/', matchesPublished: true });
    await expect(createPageMethods(SERVER).createPageView('pg_1')).rejects.toThrow(
      'not on this server'
    );
  });

  it('throws a refusal with its status', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ code: 'owner_only' }, { status: 403 }))
    );
    await expect(createPageMethods(SERVER).createPageView('pg_1')).rejects.toMatchObject({
      status: 403,
    });
  });
});

describe('a page change', () => {
  const methods = createPageMethods(SERVER);
  const page = { pageId: 'pg_1' };
  const expected = {
    waysIn: { link: false, password: false, list: false },
    newestVersion: 1,
    pinnedVersion: null,
    shownDigest: 'd',
    passwordGeneration: 0,
  };

  it.each([
    ['updatePage', () => methods.updatePage({ ...page, expectDigest: 'd', expect: expected })],
    ['takeDownPage', () => methods.takeDownPage('pg_1')],
    ['sharePagePassword', () => methods.sharePagePassword('pg_1')],
    ['sharePageLink', () => methods.sharePageLink('pg_1')],
    ['newPagePassword', () => methods.newPagePassword('pg_1')],
    ['unsharePage', () => methods.unsharePage('pg_1')],
    [
      'addToPageList',
      () => methods.addToPageList({ ...page, add: { kind: 'domain', value: 'example.com' } }),
    ],
  ])('%s throws when the answer only asks for a yes', async (_, change) => {
    answer({ status: 'approval_required', approvalId: 'a-1' });
    await expect(change()).rejects.toMatchObject({
      status: 202,
      message: expect.stringContaining('Nothing changed'),
    });
  });

  it('answers a change that ran', async () => {
    answer({ takenDown: true });
    await expect(methods.takeDownPage('pg_1')).resolves.toBeUndefined();
    answer({ page, password: 'made-up' });
    await expect(methods.sharePagePassword('pg_1')).resolves.toMatchObject({ page });
  });
});

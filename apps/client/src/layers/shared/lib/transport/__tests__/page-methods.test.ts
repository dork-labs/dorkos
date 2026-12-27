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

describe('takeDownPage', () => {
  it('resolves once the page is down, and throws while a yes is still asked for', async () => {
    const methods = createPageMethods(SERVER);
    answer({ takenDown: true });
    await expect(methods.takeDownPage('pg_1')).resolves.toBeUndefined();
    answer({ status: 'approval_required', approvalId: 'a-1' });
    await expect(methods.takeDownPage('pg_1')).rejects.toMatchObject({
      status: 202,
      message: expect.stringContaining('still up'),
    });
  });
});

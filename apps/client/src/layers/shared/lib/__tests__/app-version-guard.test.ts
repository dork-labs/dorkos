// @vitest-environment jsdom
/**
 * A page older than its server sends no change (DOR-5515): once an answer
 * names another server version, a change never reaches `fetch`, reads still
 * go, and the server's own refusal of a first change is held the same way.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  APP_VERSION_CHANGED_CODE,
  APP_VERSION_HEADER,
  EXPECTED_APP_VERSION_HEADER,
} from '@dorkos/shared/app-version';
import {
  appVersionAwareFetch,
  getAppOutdated,
  resetAppVersionForTests,
} from '../app-version-guard';

/** A server answering as `version`, with `status` and `body`. */
const server = (version: string, status = 200, body: unknown = {}) =>
  vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify(body), { status, headers: { [APP_VERSION_HEADER]: version } })
  );

/** Whether a promise is still waiting after the event loop turns. */
async function stillWaiting(promise: Promise<unknown>): Promise<boolean> {
  const waited = new Promise<boolean>((resolve) => setTimeout(resolve, 20, true));
  return Promise.race([promise.then(() => false), waited]);
}

afterEach(() => resetAppVersionForTests());

describe('appVersionAwareFetch', () => {
  it('sends a change with the version it first heard, and leaves other origins alone', async () => {
    const base = server('1.0.0');
    const guarded = appVersionAwareFetch(base, 'http://localhost:4242');
    await guarded('/api/things');
    expect((await guarded('/api/things', { method: 'POST' })).status).toBe(200);
    await guarded('https://example.com/api/things', { method: 'POST' });
    const sent = base.mock.calls.map(([, init]) => new Headers(init?.headers));
    expect(sent.map((h) => h.get(EXPECTED_APP_VERSION_HEADER))).toEqual([null, '1.0.0', null]);
    expect(getAppOutdated()).toBe(false);
  });

  it('holds every change once an answer names another version, and reads still go', async () => {
    const base = server('1.0.0');
    const guarded = appVersionAwareFetch(base, 'http://localhost:4242');
    await guarded('/api/things');
    base.mockImplementation(server('1.1.0'));
    await guarded('/api/things');
    expect(getAppOutdated()).toBe(true);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(await stillWaiting(guarded('/api/holds/h1/cancel', { method }))).toBe(true);
    }
    expect((await guarded('/api/things')).status).toBe(200);
    expect(base.mock.calls.map(([, init]) => init?.method ?? 'GET')).toEqual(['GET', 'GET', 'GET']);
  });

  it('holds a first change the server refused as from an older page', async () => {
    const base = server('1.0.0');
    const guarded = appVersionAwareFetch(base, 'http://localhost:4242');
    await guarded('/api/things');
    base.mockImplementation(server('1.0.0', 409, { code: APP_VERSION_CHANGED_CODE }));
    expect(await stillWaiting(guarded('/api/renamed', { method: 'POST' }))).toBe(true);
    expect(getAppOutdated()).toBe(true);
  });
});

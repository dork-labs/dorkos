/** The signed-in device and owner-factor calls send exactly the requests the hand-written ones did (DOR-5473). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PASSKEY_CHECK_CODE } from '@dorkos/shared/signed-in-devices';
import { createDeviceMethods } from '../device-methods';
import { answer, firstRequest } from './request-stub';

/** The first request, with `fetch`'s own GET default named and its JSON type read. */
function sent(fetchMock: ReturnType<typeof answer>) {
  const request = firstRequest(fetchMock);
  const init = fetchMock.mock.calls[0]![1];
  return {
    ...request,
    method: request.method ?? 'GET',
    type: new Headers(init?.headers).get('Content-Type'),
  };
}

/** Answer every request with `status` and `body`. */
function refuse(status: number, body: unknown) {
  const fetchMock = vi.fn(
    async (_url: unknown, _init?: RequestInit) => new Response(JSON.stringify(body), { status })
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe('createDeviceMethods', () => {
  const methods = createDeviceMethods('/api');
  const json = 'application/json';

  it('sends each moved call at the same path, method and body', async () => {
    const calls: Array<[() => Promise<unknown>, ReturnType<typeof sent>]> = [
      [
        () => methods.listSignedInDevices(),
        { url: '/api/devices/sessions?limit=200', method: 'GET', body: undefined, type: json },
      ],
      [
        () => methods.signOutDevice('s 1/x'),
        { url: '/api/devices/sessions/s%201%2Fx', method: 'DELETE', body: undefined, type: json },
      ],
      [
        () => methods.setDeviceRunsAgents('s/1', true),
        {
          url: '/api/devices/sessions/s%2F1/runs-agents',
          method: 'PUT',
          body: '{"on":true}',
          type: json,
        },
      ],
      [
        () => methods.setDeviceRunsAgents('s/1', false, { id: 'cred' }),
        {
          url: '/api/devices/sessions/s%2F1/runs-agents',
          method: 'PUT',
          body: '{"on":false,"passkey":{"id":"cred"}}',
          type: json,
        },
      ],
      [
        () => methods.signOutEverywhereElse(),
        { url: '/api/devices/sessions', method: 'DELETE', body: undefined, type: json },
      ],
      [
        () => methods.listNetworkSignInRequests(),
        { url: '/api/devices/sign-in-requests', method: 'GET', body: undefined, type: json },
      ],
      [
        () => methods.approveNetworkSignIn('r/1'),
        {
          url: '/api/devices/sign-in-requests/r%2F1/decision',
          method: 'POST',
          body: '{"answer":"approve"}',
          type: json,
        },
      ],
      [
        () => methods.approveNetworkSignIn('r/1', { id: 'cred' }),
        {
          url: '/api/devices/sign-in-requests/r%2F1/decision',
          method: 'POST',
          body: '{"answer":"approve","passkey":{"id":"cred"}}',
          type: json,
        },
      ],
      [
        () => methods.declineNetworkSignIn('r/1'),
        {
          url: '/api/devices/sign-in-requests/r%2F1/decision',
          method: 'POST',
          body: '{"answer":"decline"}',
          type: json,
        },
      ],
      [
        () => methods.listOwnerFactors(),
        { url: '/api/owner-factors', method: 'GET', body: undefined, type: json },
      ],
      [
        () => methods.finishAddingPasskey({ id: 'cred', type: 'public-key' }),
        {
          url: '/api/owner-factors/passkeys',
          method: 'POST',
          body: '{"response":{"id":"cred","type":"public-key"}}',
          type: json,
        },
      ],
      [
        () => methods.confirmAuthenticator('f/1', '123456'),
        {
          url: '/api/owner-factors/authenticators',
          method: 'POST',
          body: '{"setupId":"f/1","code":"123456"}',
          type: json,
        },
      ],
      [
        () => methods.startAddingPasskey('Laptop', { id: 'cred' }),
        {
          url: '/api/owner-factors/passkeys/options',
          method: 'POST',
          body: '{"label":"Laptop","passkey":{"id":"cred"}}',
          type: json,
        },
      ],
      [
        () => methods.startAddingAuthenticator('Phone'),
        {
          url: '/api/owner-factors/authenticator-setups',
          method: 'POST',
          body: '{"label":"Phone"}',
          type: json,
        },
      ],
      [
        () => methods.removeOwnerFactor('f/1'),
        { url: '/api/owner-factors/f%2F1', method: 'DELETE', body: '{}', type: json },
      ],
      [
        () => methods.removeOwnerFactor('f/1', { id: 'cred' }),
        {
          url: '/api/owner-factors/f%2F1',
          method: 'DELETE',
          body: '{"passkey":{"id":"cred"}}',
          type: json,
        },
      ],
    ];
    for (const [call, expected] of calls) {
      const fetchMock = answer({
        code: 'C0DE',
        expiresAt: '2026-11-27T00:00:00.000Z',
        sessions: [],
        nextCursor: null,
      });
      await call();
      expect(sent(fetchMock)).toEqual(expected);
      expect(fetchMock.mock.calls[0]![1]).toMatchObject({ credentials: 'include' });
    }
  });

  it('reads every page of signed-in devices, in server order', async () => {
    const pages = [
      { sessions: [{ id: 'd1' }], canSignOutOthers: true, nextCursor: 'c1' },
      { sessions: [{ id: 'd2' }], canSignOutOthers: false, nextCursor: null },
    ];
    const fetchMock = answer(null).mockImplementation(
      async () => new Response(JSON.stringify(pages.shift()))
    );
    const list = await methods.listSignedInDevices();
    expect(list.sessions.map((device) => device.id)).toEqual(['d1', 'd2']);
    // Whether others may be signed out is the first page's answer.
    expect(list.canSignOutOthers).toBe(true);
    expect(fetchMock.mock.calls[1]![0]).toBe('/api/devices/sessions?limit=200&cursor=c1');
  });

  it('answers the approved code, and still reads a passkey check from a 428', async () => {
    answer({ code: 'C0DE', expiresAt: '2026-11-27T00:00:00.000Z' });
    await expect(methods.approveNetworkSignIn('r1')).resolves.toEqual({
      kind: 'approved',
      code: 'C0DE',
      expiresAt: '2026-11-27T00:00:00.000Z',
    });
    const options = { challenge: 'abc' };
    refuse(428, { code: PASSKEY_CHECK_CODE, options });
    await expect(methods.approveNetworkSignIn('r1')).resolves.toEqual({
      kind: 'passkey-check',
      options,
    });
    refuse(428, { code: PASSKEY_CHECK_CODE, options });
    await expect(methods.setDeviceRunsAgents('s1', true)).resolves.toEqual({
      kind: 'passkey-check',
      options,
    });
  });
});

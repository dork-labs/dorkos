/** The relay claim-feed and binding-move calls send exactly the requests the hand-written ones did (DOR-5473). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { problemType } from '@dorkos/shared/problem';
import { createRelayMethods } from '../relay-methods';
import { answer, firstRequest } from './request-stub';

/** The first request, with `fetch`'s own GET default named. */
function sent(fetchMock: ReturnType<typeof answer>) {
  const request = firstRequest(fetchMock);
  return { ...request, method: request.method ?? 'GET' };
}

afterEach(() => vi.unstubAllGlobals());

/** A problem document the server sends with a refusal. */
const refusal = (code: 'chat_route_widens' | 'not_found', status: number) => ({
  type: problemType(code),
  title: 'Refused.',
  status,
  code,
  detail: 'Refused.',
});

describe('createRelayMethods', () => {
  const methods = createRelayMethods('/api', () => 'client-1');

  it('sends each moved call at the same path, method and body', async () => {
    const calls: Array<[() => Promise<unknown>, ReturnType<typeof sent>]> = [
      [
        // A move always widens: the widening door, which asks the owner (A1 ruling R6).
        () => methods.moveBinding('b 1/x', 'agent-2'),
        {
          url: '/api/relay/bindings/widenings',
          method: 'POST',
          body: '{"bindingId":"b 1/x","agentId":"agent-2"}',
        },
      ],
      [
        () => methods.updateBinding('b1', { label: 'Ops' }),
        { url: '/api/relay/bindings/b1', method: 'PATCH', body: '{"label":"Ops"}' },
      ],
      [
        () => methods.deleteBinding('b 1/x'),
        { url: '/api/relay/bindings/b%201%2Fx', method: 'DELETE', body: undefined },
      ],
      [
        () => methods.removeRelayAdapter('tg 1'),
        { url: '/api/relay/adapters/tg%201', method: 'DELETE', body: undefined },
      ],
      [
        () => methods.toggleRelayAdapter('tg', true),
        { url: '/api/relay/adapters/tg/enabled', method: 'PUT', body: undefined },
      ],
      [
        () => methods.toggleRelayAdapter('tg', false),
        { url: '/api/relay/adapters/tg/enabled', method: 'DELETE', body: undefined },
      ],
      [
        () => methods.listUnclaimedChats(),
        { url: '/api/relay/unclaimed-chats', method: 'GET', body: undefined },
      ],
      [
        () => methods.listUnclaimedChats('pending'),
        { url: '/api/relay/unclaimed-chats?status=pending', method: 'GET', body: undefined },
      ],
      [
        () => methods.claimUnclaimedChat('c/1', { agentId: 'agent-2', label: 'Ops', bridge: true }),
        {
          url: '/api/relay/unclaimed-chats/c%2F1/binding',
          method: 'POST',
          body: '{"agentId":"agent-2","label":"Ops","bridge":true}',
        },
      ],
      [
        () => methods.ignoreUnclaimedChat('c/1'),
        { url: '/api/relay/unclaimed-chats/c%2F1/ignore', method: 'POST', body: undefined },
      ],
      [
        () => methods.blockUnclaimedChat('c/1'),
        { url: '/api/relay/unclaimed-chats/c%2F1/block', method: 'POST', body: undefined },
      ],
      [
        () => methods.leaveUnclaimedChat('c/1'),
        { url: '/api/relay/unclaimed-chats/c%2F1/leave', method: 'POST', body: undefined },
      ],
    ];
    for (const [call, expected] of calls) {
      const fetchMock = answer({ binding: {}, chats: [] });
      await call();
      expect(sent(fetchMock)).toEqual(expected);
      expect(fetchMock.mock.calls[0]![1]).toMatchObject({ credentials: 'include' });
    }
  });

  it('unwraps the moved binding and the chat list', async () => {
    answer({ binding: { id: 'b1' } });
    await expect(methods.moveBinding('b1', 'a2')).resolves.toEqual({ id: 'b1' });
    answer({ chats: [{ id: 'c1' }] });
    await expect(methods.listUnclaimedChats()).resolves.toEqual([{ id: 'c1' }]);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 204 }))
    );
    await expect(methods.ignoreUnclaimedChat('c1')).resolves.toBeUndefined();
  });

  // The server decides what widens; the app sends a refused change on to the widening door.
  it.each([
    [
      'a change',
      () => methods.updateBinding('b1', { canInitiate: true }),
      '{"bindingId":"b1","canInitiate":true}',
    ],
    [
      'a new route',
      () => methods.createBinding({ adapterId: 'tg', agentId: 'a1', canInitiate: true }),
      '{"adapterId":"tg","agentId":"a1","canInitiate":true}',
    ],
  ])('sends %s the server says widens to the widening door', async (_label, call, body) => {
    const fetchMock = vi.fn(async (url: unknown) =>
      String(url).endsWith('/widenings')
        ? new Response(JSON.stringify({ binding: { id: 'b1' } }), { status: 200 })
        : new Response(JSON.stringify(refusal('chat_route_widens', 403)), {
            status: 403,
            headers: { 'Content-Type': 'application/problem+json' },
          })
    );
    vi.stubGlobal('fetch', fetchMock);
    await expect(call()).resolves.toEqual({ id: 'b1' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(url).toBe('/api/relay/bindings/widenings');
    expect(init).toMatchObject({ method: 'POST', body });
  });

  it('throws any other refusal as it came, without trying the widening door', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify(refusal('not_found', 404)), {
          status: 404,
          headers: { 'Content-Type': 'application/problem+json' },
        })
    );
    vi.stubGlobal('fetch', fetchMock);
    await expect(methods.updateBinding('b1', { label: 'x' })).rejects.toMatchObject({
      code: 'not_found',
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});

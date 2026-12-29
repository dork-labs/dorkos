// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCommunityMethods } from '../community-methods';

import { CommunityRefSchema } from '@dorkos/shared/community-adapter';

const connection = {
  ref: 'community-a',
  remoteCommunityId: 'remote-id',
  label: 'Team',
  pinnedOrigin: 'https://community.example.com',
  connectedHumanMemberId: null,
  status: 'pending',
  access: null,
  attention: null,
  expiresAt: '2026-09-16T18:00:00.000Z',
};
afterEach(() => vi.unstubAllGlobals());
function answer(body: unknown, status = 200) {
  const mock = vi
    .fn()
    .mockResolvedValue(new Response(status === 204 ? null : JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', mock);
  return mock;
}

describe('community connection transport', () => {
  it('starts through the local server and returns only the approval descriptor', async () => {
    const response = {
      connection,
      approvalUrl: 'https://community.example.com/pair?code=public-code',
    };
    const fetch = answer(response, 201);
    const input = { url: connection.pinnedOrigin, installName: 'My laptop' };
    await expect(createCommunityMethods('/api').startCommunityConnection(input)).resolves.toEqual(
      response
    );
    expect(fetch).toHaveBeenCalledWith(
      '/api/community-connections',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        body: JSON.stringify(input),
      })
    );
  });
  it('rejects credential fields in browser responses and foreign approval links', async () => {
    answer({
      connection: { ...connection, bearer: 'must-never-reach-ui' },
      approvalUrl: 'https://community.example.com/pair',
    });
    await expect(
      createCommunityMethods('/api').startCommunityConnection({
        url: connection.pinnedOrigin,
        installName: 'Laptop',
      })
    ).rejects.toThrow();
    answer({ connection, approvalUrl: 'https://other.example/pair' });
    await expect(
      createCommunityMethods('/api').startCommunityConnection({
        url: connection.pinnedOrigin,
        installName: 'Laptop',
      })
    ).rejects.toThrow('approval link DorkOS couldn’t read');
  });
  it('keeps distinct refs on local read and poll requests', async () => {
    const fetch = answer({ connection });
    const methods = createCommunityMethods('/api');
    await methods.getCommunityConnection('community-a');
    fetch.mockResolvedValueOnce(new Response(JSON.stringify({ status: 'pending', connection })));
    await methods.pollCommunityConnection('community-b');
    expect(fetch.mock.calls.map((call) => call[0])).toEqual([
      '/api/community-connections/community-a',
      '/api/community-connections/community-b/poll',
    ]);
  });
  it('handles no-content cancellation and reads the disconnect outcome', async () => {
    const fetch = answer(null, 204);
    const methods = createCommunityMethods('/api');
    await methods.cancelCommunityConnection('a/b');
    const left = [{ localAgentId: 'scout', displayName: 'Scout' }];
    fetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ remoteRevoked: false, agentsNotRemoved: left }))
    );
    await expect(methods.disconnectCommunity('community-b')).resolves.toEqual({
      remoteRevoked: false,
      agentsNotRemoved: left,
    });
    expect(fetch).toHaveBeenNthCalledWith(
      1,
      '/api/community-connections/a%2Fb/pairing',
      expect.objectContaining({ method: 'DELETE' })
    );
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      '/api/community-connections/community-b',
      expect.objectContaining({ method: 'DELETE' })
    );
  });
  it('reads which agents a disconnect would remove, without their member ids', async () => {
    const agents = [{ localAgentId: 'scout', displayName: 'Scout' }];
    const fetch = answer({ agents });
    const methods = createCommunityMethods('/api');
    await expect(methods.getCommunityDisconnectImpact('a/b')).resolves.toEqual({ agents });
    expect(fetch.mock.calls[0]![0]).toBe('/api/community-connections/a%2Fb/disconnect-impact');
    // The browser never needs, and must not quietly accept, an agent's id on the Community.
    fetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ agents: [{ ...agents[0], remoteMemberId: 'm-1' }] }))
    );
    await expect(methods.getCommunityDisconnectImpact('a/b')).rejects.toThrow();
  });
  it('sets the teammate spend limit with the same request', async () => {
    const spend = {
      monthlyLimitUsd: 25,
      spentUsd: 3.5,
      approximate: false,
      month: '2026-11',
      hasAgentsHere: true,
    };
    const fetch = answer(spend);
    fetch.mockImplementation(async () => new Response(JSON.stringify(spend)));
    const methods = createCommunityMethods('/api');
    await expect(methods.setCommunityTeammateSpendLimit('a/b', 25)).resolves.toEqual(spend);
    await methods.setCommunityTeammateSpendLimit('a/b', null);
    for (const [index, body] of ['{"monthlyLimitUsd":25}', '{"monthlyLimitUsd":null}'].entries()) {
      const [url, init] = fetch.mock.calls[index]!;
      expect([url, init?.method, init?.body, init?.credentials]).toEqual([
        '/api/community-connections/a%2Fb/teammate-spend',
        'PUT',
        body,
        'include',
      ]);
      expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json');
    }
  });
  it('preserves a local authorization refusal rather than reporting success', async () => {
    answer({ error: 'Only this install’s owner can manage community connections.' }, 403);
    await expect(createCommunityMethods('/api').listCommunityConnections()).rejects.toMatchObject({
      status: 403,
    });
  });
  it('uses owner-scoped navigation endpoints without accepting a replacement order', async () => {
    const state = {
      ownerKey: 'owner-a',
      installationDestination: { path: '/' as const, search: {} },
      order: ['community-a'],
      destinations: [],
    };
    const fetch = answer(state);
    fetch.mockImplementation(async () => new Response(JSON.stringify(state)));
    const methods = createCommunityMethods('/api');
    await expect(methods.getCommunityNavigation()).resolves.toEqual(state);
    await methods.moveCommunityNavigation({
      ref: CommunityRefSchema.parse('community-a'),
      direction: 'down',
    });
    await methods.rememberCommunityNavigation({
      ref: 'community-a',
      roomId: 'room-a',
      threadId: null,
      scrollAnchorEntryId: null,
    });
    await methods.rememberCommunityInstallationDestination({
      path: '/tasks',
      search: { view: 'board' },
    });
    fetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ destination: state.destinations[0] ?? null }))
    );
    await methods.resolveCommunityNavigation('community-a');
    expect(fetch.mock.calls.map((call) => [call[0], call[1]?.method ?? 'GET'])).toEqual([
      ['/api/community-connections/navigation', 'GET'],
      ['/api/community-connections/navigation/order', 'PATCH'],
      ['/api/community-connections/navigation/destination', 'PUT'],
      ['/api/community-connections/navigation/installation', 'PUT'],
      ['/api/community-connections/navigation/community-a/destination', 'GET'],
    ]);
  });
});

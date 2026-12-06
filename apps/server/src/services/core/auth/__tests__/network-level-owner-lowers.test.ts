/**
 * DOR-4977, Security t2d 12-04: the network list passes six connection writes
 * on to their route, which keeps them to the owner's own sign-in. Every other
 * write under a connection stays refused by the list, whatever its spelling.
 */
import { describe, expect, it } from 'vitest';

import { networkLevelRefusal } from '../sessions/network-level.js';

const NETWORK = {
  headers: { host: '192.168.1.20:4243' },
  peerAddress: '192.168.1.31',
  ingress: 'lan' as const,
};

/** What a request from the network gets from the real list, by every spelling given. */
function surfaceOf(method: string, ...paths: string[]) {
  return networkLevelRefusal({ method, paths, facts: NETWORK })?.surface;
}

const C = '/api/connectors/connections/conn-north';

describe('the network list on a connection', () => {
  it.each([
    ['POST', `${C}/pause`],
    ['PUT', `${C}/exclusions/agent-ada`],
    ['DELETE', `${C}/every-agent`],
    ['DELETE', `${C}/agent-allowances/agent-ada`],
    ['DELETE', `${C}/events/subscriptions/sub-1`],
    ['PUT', `${C}/writes-back`],
  ])('passes %s %s on to its route', (method, path) => {
    expect(surfaceOf(method, path)).toBeUndefined();
    // As a lenient router would read it: case, doubled and trailing slashes.
    expect(surfaceOf(method, `${path.toUpperCase()}/`)).toBeUndefined();
  });

  it.each([
    // Raises: a new sign-in, turning an account back on, letting an agent back in,
    // an agent's yes, an app's updates for an agent, a signing secret.
    ['POST', '/api/connectors/connections'],
    ['POST', `${C}/resume`],
    ['POST', `${C}/reconnect`],
    ['DELETE', `${C}/exclusions/agent-ada`],
    ['PUT', `${C}/agent-allowances/agent-ada`],
    ['POST', `${C}/events/subscriptions`],
    ['PUT', `${C}/events/source`],
    // Lowers, but not undoable from the network, or not in this change (Security t2d 12-04).
    ['DELETE', C],
    ['PATCH', C],
    ['DELETE', `${C}/listing`],
  ])('still refuses %s %s', (method, path) => {
    expect(surfaceOf(method, path)).toBe('front-door');
  });

  it('passes a write on only by its own method', () => {
    expect(surfaceOf('DELETE', `${C}/pause`)).toBe('front-door');
    expect(surfaceOf('POST', `${C}/writes-back`)).toBe('front-door');
    expect(surfaceOf('PUT', `${C}/every-agent`)).toBe('front-door');
  });

  it('refuses when any spelling names another route', () => {
    // An encoded slash decodes to a longer path: the decoded spelling keeps the refusal.
    const raw = '/api/connectors/connections/a%2Fb/pause';
    expect(surfaceOf('POST', raw, decodeURIComponent(raw))).toBe('front-door');
    expect(surfaceOf('POST', `${C}/pause`, `${C}/resume`)).toBe('front-door');
    expect(surfaceOf('POST', `${C}/pause/extra`)).toBe('front-door');
    expect(surfaceOf('PUT', `${C}/exclusions/a/b`)).toBe('front-door');
  });

  it('leaves a key to the route, whose owner bar refuses it', () => {
    const keyed = networkLevelRefusal({
      method: 'POST',
      paths: [`${C}/pause`],
      facts: { ...NETWORK, headers: { ...NETWORK.headers, authorization: 'Bearer made-up' } },
    });
    expect(keyed).toBeUndefined();
  });

  it('keeps the spending entry beside it', () => {
    expect(surfaceOf('PUT', '/api/connectors/spending/limit')).toBe('spending');
  });
});

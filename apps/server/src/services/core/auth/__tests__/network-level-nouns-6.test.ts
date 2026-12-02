/**
 * DOR-4982 batch 6: the account link, account exports, space restores and moves,
 * and the local browser name a thing instead of an action. Each rename answers a
 * device on the network as its old path did, read through the real central list.
 * One rule named old paths (the account link); every other row had no rule and
 * still has none.
 */
import { describe, expect, it } from 'vitest';

import {
  matchNetworkRefusedRoute,
  NETWORK_REFUSED_ROUTES,
  networkLevelRefusal,
} from '../sessions/network-level.js';

/** The one edited rule, as it reads now, mapped to how it read before. */
const OLD_RULES: Record<string, RegExp> = {
  [String.raw`^\/api\/cloud\/(?:link-flows|account-link)$`]:
    /^\/api\/cloud\/(?:link\/start|unlink)$/,
};

/** The central list as it stood before the batch 6 edit. */
const BEFORE = NETWORK_REFUSED_ROUTES.map((route) => ({
  ...route,
  pattern: OLD_RULES[route.pattern.source] ?? route.pattern,
}));

const split = (line: string) => line.split(' ') as [string, string];

/** What the list answered a line before the edit. */
function before(line: string) {
  const [method, path] = split(line);
  const write = !['GET', 'HEAD', 'OPTIONS'].includes(method);
  return BEFORE.find(
    (route) =>
      (route.methods === 'all' || (route.methods === 'writes' ? write : method === 'DELETE')) &&
      route.pattern.test(path)
  )?.surface;
}

/** What a request from the network gets now, through the real refusal. */
function now(line: string) {
  const [method, path] = split(line);
  const facts = {
    headers: { host: '192.168.1.20:4243' },
    peerAddress: '192.168.1.31',
    ingress: 'wifi' as const,
  };
  const refusal = networkLevelRefusal({ method, paths: [path], facts });
  expect(refusal?.surface).toBe(matchNetworkRefusedRoute(method, [path], false)?.surface);
  return refusal?.surface;
}

describe('the network level after batch 6', () => {
  it('reads the edited rule', () => {
    const sources = NETWORK_REFUSED_ROUTES.map((route) => route.pattern.source);
    for (const source of Object.keys(OLD_RULES)) expect(sources).toContain(source);
  });

  it.each([
    ['front-door', 'POST /api/cloud/link/start', 'POST /api/cloud/link-flows'],
    ['front-door', 'POST /api/cloud/unlink', 'DELETE /api/cloud/account-link'],
    [undefined, 'GET /api/cloud/link/status', 'GET /api/cloud/account-link'],
    [undefined, 'POST /api/cloud/link/check', 'POST /api/cloud/account-link/checks'],
    [undefined, 'POST /api/cloud/account/export', 'POST /api/cloud/account/exports'],
    [
      undefined,
      'POST /api/cloud/communities/c1/restore',
      'POST /api/cloud/communities/c1/restorations',
    ],
    [
      undefined,
      'POST /api/cloud/communities/moves/m1/upload',
      'PUT /api/cloud/communities/moves/m1/file',
    ],
    [undefined, 'POST /api/local-browser/open', 'POST /api/local-browser/windows'],
    [undefined, 'POST /api/local-browser/sign-in', 'POST /api/local-browser/sign-in-window'],
    [undefined, 'POST /api/local-browser/sign-in/done', 'DELETE /api/local-browser/sign-in-window'],
    [undefined, 'POST /api/local-browser/handoff/stop', 'DELETE /api/local-browser/handoff'],
  ])('answered the network with %s for %s, as %s answers now', (surface, old, renamed) => {
    expect(before(old)).toBe(surface);
    expect(now(renamed)).toBe(surface);
  });

  it('refuses nothing new after the batch 6 edit', () => {
    for (const line of [
      'DELETE /api/cloud/link-flows/current',
      'GET /api/cloud/status',
      'POST /api/cloud/account/deletion',
      'GET /api/local-browser/handoff/state',
      'POST /api/local-browser/handoff/hand-back',
    ]) {
      expect(now(line)).toBe(before(line));
    }
  });
});

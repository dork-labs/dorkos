/**
 * The network level refuses every agent-shell connector door (DOR-5645), reads included, on every
 * way in that is not this computer: the network, the own tunnel and managed remote access. The
 * `agent-shell` bar refuses them too (`routes/__tests__/agent-shell-door.test.ts`); this is the
 * network census saying so on its own.
 */
import { describe, expect, it } from 'vitest';
import { NOT_FROM_NETWORK, networkLevelRefusal } from '../sessions/network-level.js';

const DOORS = [
  ['GET', '/api/shell/connections/c1/operations'],
  ['POST', '/api/shell/connector-reads'],
  ['POST', '/api/shell/connector-writes'],
] as const;

const FROM_THE_NETWORK = {
  headers: { host: '192.168.1.20:4243' },
  peerAddress: '192.168.1.31',
  ingress: 'lan' as const,
};

describe('the agent-shell doors on the network level', () => {
  it.each(DOORS)('refuses %s %s from the network', (method, path) => {
    const refusal = networkLevelRefusal({ method, paths: [path], facts: FROM_THE_NETWORK });
    expect(refusal).toMatchObject({ status: 403, code: NOT_FROM_NETWORK, surface: 'front-door' });
  });

  it.each(DOORS)('leaves %s %s to the bar at this computer', (method, path) => {
    const facts = {
      headers: { host: 'localhost:4242' },
      peerAddress: '127.0.0.1',
      ingress: 'direct' as const,
    };
    expect(networkLevelRefusal({ method, paths: [path], facts })).toBeUndefined();
  });
});

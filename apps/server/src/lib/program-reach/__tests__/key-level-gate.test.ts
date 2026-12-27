/**
 * The gate for a program's key on a hand-written route (spec `send-to-an-agent`
 * §7.3, DOR-5325): who it judges, and that its two lists stay true. The routes
 * themselves are driven in `routes/__tests__/program-reach-*.test.ts`.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import type { ApiEnv } from '../../../http/api-chain.js';
import { composeCapabilityRegistryForDocs } from '../../../services/core/self-description/dorkos-registry.js';
import { doorMatches } from '../chat-doors.js';
import { HELD_ROUTES, keyLevelGate, OPEN_WRITES } from '../key-level-gate.js';
import { installProgramReach } from '../program-reach.js';
import { installPrograms, keyUser } from './program-fixture.js';

type Variables = ApiEnv['Variables'];
/** What a proxy on this computer adds for a caller on another one. */
const ELSEWHERE = { 'x-forwarded-for': '203.0.113.9' };
const HELD = '/api/ext/made-up-app/items';
const LIVE = { agentPath: '/made-up', displayName: 'Made up', createdAt: '2026-01-01T00:00:00Z' };
const DEAD = { ...LIVE, inactive: 'revoked' };

/** One request through the gate, as the chain hands it a caller it has resolved. */
async function call(
  caller: { user?: unknown; agentIdentity?: unknown },
  { method = 'POST', at = HELD, headers = {} } = {}
): Promise<number> {
  const app = new Hono<ApiEnv>();
  app.use(async (c, next) => {
    if (caller.user) c.set('user', caller.user as Variables['user']);
    if (caller.agentIdentity) c.set('agentIdentity', caller.agentIdentity as never);
    await next();
  });
  app.use(keyLevelGate);
  app.all('*', (c) => c.json({}));
  const socket = { remoteAddress: '127.0.0.1' };
  const incoming = { headers: { host: 'localhost', ...headers }, socket, method };
  return (await app.request(at, { method }, { incoming })).status;
}

const level = (name: keyof typeof PROGRAM_LEVELS) => ({
  row: { reach: 'all' as const, levelJson: JSON.stringify(PROGRAM_LEVELS[name]) },
});
const install = (savedKeyId?: string) =>
  installPrograms(
    [
      { id: 'none', row: { reach: 'all' } },
      { id: 'read', ...level('Read only') },
      { id: 'ask', ...level('Ask first') },
      { id: 'act', ...level('Act') },
      { id: 'full', ...level('Full autonomy') },
    ],
    [],
    savedKeyId
  );
beforeEach(() => void install());
afterEach(() => installProgramReach(null));

describe('a write on a held route', () => {
  it.each([
    ['a key with no level', { user: keyUser('none') }, 403],
    ['a key at Read only', { user: keyUser('read') }, 403],
    ['a key at Ask first', { user: keyUser('ask') }, 403],
    ['a key at Act', { user: keyUser('act') }, 403],
    ['a key at Full autonomy', { user: keyUser('full') }, 200],
    ['a key with no row', { user: keyUser('unknown') }, 403],
    ['a key with no record id', { user: { userId: 'owner-1', credential: 'api-key' } }, 403],
    ['a key beside a switched-off agent', { user: keyUser('act'), agentIdentity: DEAD }, 403],
    ['a key beside a live agent', { user: keyUser('none'), agentIdentity: LIVE }, 200],
    ['a live agent', { agentIdentity: LIVE }, 200],
    ['the signed-in person', { user: { userId: 'owner-1', credential: 'cookie' } }, 200],
    ['a caller with no sign-in', {}, 200],
  ])('from %s answers as its level says', async (_who, caller, want) => {
    expect(await call(caller)).toBe(want);
  });

  it('covers opening a terminal, for a key alone and not beside a live agent', async () => {
    const at = '/api/terminal';
    expect(await call({ user: keyUser('act') }, { at })).toBe(403);
    expect(await call({ user: keyUser('full') }, { at })).toBe(200);
    expect(await call({ user: keyUser('none'), agentIdentity: LIVE }, { at })).toBe(200);
  });

  it('takes the command line’s saved key at this computer only', async () => {
    install('none');
    expect(await call({ user: keyUser('none') })).toBe(200);
    expect(await call({ user: keyUser('none') }, { headers: ELSEWHERE })).toBe(403);
  });

  it('follows a change of level from the very next call', async () => {
    const db = install();
    expect(await call({ user: keyUser('full') })).toBe(200);
    db.$client.prepare("UPDATE program_callers SET level_json = NULL WHERE key_id = 'full'").run();
    expect(await call({ user: keyUser('full') })).toBe(403);
  });
});

it('leaves reads, and every other route, alone', async () => {
  const low = { user: keyUser('none') };
  for (const method of ['GET', 'HEAD']) expect(await call(low, { method })).toBe(200);
  expect(await call(low, { at: '/api/made-up' })).toBe(200);
});

describe('what the gate covers', () => {
  const baseline = path.resolve(__dirname, '../../../http/__tests__/route-census.baseline.json');
  const { routes } = JSON.parse(readFileSync(baseline, 'utf8')) as { routes: string[] };
  const under = (door: string, route: string) => {
    const [method, at] = route.split(' ') as [string, string];
    // A route that takes any method is served whichever one the door names.
    return doorMatches({ door: method === 'ALL' ? `ALL ${door.split(' ')[1]}` : door }, method, at);
  };
  const writes = routes.filter((route) => !/^(GET|HEAD) /.test(route));

  it('names no route that is gone, and no open write outside a held route', () => {
    const unserved = (door: string) => !writes.some((route) => under(door, route));
    expect(HELD_ROUTES.filter(unserved)).toEqual([]);
    expect(Object.keys(OPEN_WRITES).filter(unserved)).toEqual([]);
    const held = writes.filter((route) => HELD_ROUTES.some((door) => under(door, route)));
    expect(
      Object.keys(OPEN_WRITES).filter((open) => !held.some((route) => under(open, route)))
    ).toEqual([]);
  });

  it('holds no write the capability mount serves, so no route has two answers', () => {
    const mounted = composeCapabilityRegistryForDocs()
      .capabilities.flatMap(({ surfaces: { http } }) => (http ? [http] : []))
      .filter((http) => http.method.toUpperCase() !== 'GET')
      .map((http) => `${http.method.toUpperCase()} ${http.path.replace(/\{([^}]+)\}/g, ':$1')}`);
    expect(mounted.length).toBeGreaterThan(50);
    expect(mounted.filter((route) => HELD_ROUTES.some((door) => under(door, route)))).toEqual([]);
  });
});

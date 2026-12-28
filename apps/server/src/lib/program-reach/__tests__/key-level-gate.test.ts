/**
 * The gate for a program's key on a hand-written route (spec `send-to-an-agent`
 * §7.3, DOR-5325): who it judges, and that its two lists stay true. Where
 * it sits is proved on the real app in `http/__tests__/key-level-gate-order.test.ts`.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import type { ApiEnv } from '../../../http/api-chain.js';
import { mountedCapabilities } from '../../../routes/capability-http.js';
import { doorMatches } from '../chat-doors.js';
import { HELD_READS, keyLevelGate, OPEN_WRITES } from '../key-level-gate.js';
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

describe('a change on a hand-written route', () => {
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
    for (const low of ['none', 'read', 'ask', 'act']) {
      expect(await call({ user: keyUser(low) }, { at }), low).toBe(403);
    }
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

it('lets a key at any level read, but for a read that saves something', async () => {
  const low = { user: keyUser('none') };
  for (const method of ['GET', 'HEAD']) {
    expect(await call(low, { method })).toBe(200);
    expect(await call(low, { method, at: '/api/projects/lookup' })).toBe(403);
    expect(await call({ user: keyUser('full') }, { method, at: '/api/projects/lookup' })).toBe(200);
  }
});

it('lists no route that is gone, and none the capability mount serves', () => {
  const baseline = path.resolve(__dirname, '../../../http/__tests__/route-census.baseline.json');
  const { routes } = JSON.parse(readFileSync(baseline, 'utf8')) as { routes: string[] };
  const mounted = mountedCapabilities().flatMap(({ surfaces: { http } }) =>
    http ? [`${http.method.toUpperCase()} ${http.path.replace(/\{([^}]+)\}/g, ':$1')}`] : []
  );
  expect(mounted.length).toBeGreaterThan(300);
  const matching = (door: string, list: readonly string[]) =>
    list.filter((route) => doorMatches({ door }, ...(route.split(' ') as [string, string])));
  for (const door of [...Object.keys(OPEN_WRITES), ...Object.keys(HELD_READS)]) {
    expect(matching(door, routes), door).not.toEqual([]);
    expect(matching(door, mounted), door).toEqual([]);
  }
});

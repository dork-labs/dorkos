/**
 * A program's key on every change written by hand (spec `send-to-an-agent`
 * §7.3, DOR-5325), on a real server: below Full autonomy each one is refused
 * by the one gate (`lib/program-reach/key-level-gate.ts`), whatever the route.
 * The list is the committed route census, so a new route is swept unnamed. The
 * few where no key is read are named, each with why (`ahead-of-key-gate.ts`).
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createDb } from '@dorkos/db';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OPEN_WRITES } from '../../../lib/program-reach/key-level-gate.js';
import { honoPath, mountedCapabilities, routeKey } from '../../../routes/capability-http.js';
import { ANSWERS_AHEAD, READS_NO_KEY } from '../ahead-of-key-gate.js';
import { writeProgramKey } from '../program-keys.js';
import {
  BOOT_HOOK_TIMEOUT_MS,
  CASE_TIMEOUT_MS,
  CLOSE_HOOK_TIMEOUT_MS,
  bootComposedServer,
  type ComposedServer,
} from './harness.js';

/** Every hand-written change the server answers, as the census names it. */
function handWrites(): string[] {
  const baseline = path.resolve(__dirname, '../route-census.baseline.json');
  const { routes } = JSON.parse(readFileSync(baseline, 'utf8')) as { routes: string[] };
  const mounted = new Set(
    mountedCapabilities().map(({ surfaces }) =>
      routeKey(surfaces.http!.method, honoPath(surfaces.http!.path))
    )
  );
  return routes.filter((route) => {
    const [method, at] = route.split(' ') as [string, string];
    if (method === 'GET' || route in ANSWERS_AHEAD || route in OPEN_WRITES) return false;
    // `ALL /mcp` is open, so its one-method rows are too.
    return !(`ALL ${at}` in OPEN_WRITES) && !mounted.has(routeKey(method, at));
  });
}

let server: ComposedServer;
let home: string;

async function send(level: string, method: string, at: string, body: unknown = {}) {
  const res = await fetch(server.baseUrl + at, {
    method,
    headers: { authorization: `Bearer made-up-${level}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, text: await res.text() };
}

/** Whether an answer is the gate's own, not a route's. */
const isGates = ({ status, text }: { status: number; text: string }) =>
  status === 403 && text.includes('A key needs Full autonomy to use this path.');

beforeAll(async () => {
  server = await bootComposedServer();
  const dbPath = path.join(server.dorkHome, 'dork.db');
  const db = createDb(dbPath);
  for (const [name, level] of [
    ['none', undefined],
    ['act', PROGRAM_LEVELS.Act],
    ['full', PROGRAM_LEVELS['Full autonomy']],
  ] as const) {
    await writeProgramKey(dbPath, `made-up-${name}`, 'all');
    // With files, so the level is the only thing that can refuse the key.
    db.$client
      .prepare('UPDATE program_callers SET files = 1 WHERE key_id = ?')
      .run(`key-made-up-${name}`);
    if (!level) continue;
    db.$client
      .prepare('UPDATE program_callers SET level_json = ? WHERE key_id = ?')
      .run(JSON.stringify(level), `key-made-up-${name}`);
  }
  db.$client.close();
  const seeded = await fetch(`${server.baseUrl}/api/test/seed-agent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ slot: 'shared', instance: `hand-${randomUUID().slice(0, 8)}` }),
  });
  ({ agentDir: home } = (await seeded.json()) as { agentDir: string });
}, BOOT_HOOK_TIMEOUT_MS);
afterAll(() => server?.close(), CLOSE_HOOK_TIMEOUT_MS);

describe('a change on a hand-written route', () => {
  it.each(['none', 'act'])(
    'is refused by the gate for a key at this level: %s',
    async (level) => {
      const writes = handWrites();
      expect(writes.length).toBeGreaterThan(150);
      const passed: string[] = [];
      for (const route of writes) {
        const [method, at] = route.split(' ') as [string, string];
        const filled = at.replace(/:\w+(\{[^}]*\})?/g, 'made-up').replace(/\*/g, 'made-up');
        const answer = await send(level, method === 'ALL' ? 'POST' : method, filled);
        if (!isGates(answer)) passed.push(route);
      }
      expect(passed.sort()).toEqual(Object.keys(READS_NO_KEY).sort());
    },
    CASE_TIMEOUT_MS
  );

  it('is open to a key at Full autonomy, on the routes that edit an agent or run a mini app', async () => {
    const at = `/api/agents/current?path=${encodeURIComponent(home)}`;
    const body = { persona: `made-up persona ${randomUUID()}` };
    expect(isGates(await send('act', 'PATCH', at, body))).toBe(true);
    expect((await send('full', 'PATCH', at, body)).status).toBe(200);
    // Past the gate, an app that is not installed is not found.
    const app = '/api/ext/made-up-app/items';
    expect(isGates(await send('act', 'POST', app))).toBe(true);
    expect((await send('full', 'POST', app)).status).toBe(404);
  });
});

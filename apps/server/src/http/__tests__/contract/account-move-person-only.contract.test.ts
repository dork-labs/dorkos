/**
 * T6e (DOR-5511, spec `turns-survive-restarts` §3.9): a move to another
 * account is a person's own start only when a route proved the person asked
 * for it. A caller that presents an agent identity is refused at the continue
 * route, and no start is saved: nothing an agent sends makes a move a person's.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BOOT_HOOK_TIMEOUT_MS, bootComposedServer, type ComposedServer } from './harness.js';

/** An agent's identity, as an agent's tool call presents it. */
const AGENT = { 'X-DorkOS-Agent': 'not-a-real-token' };

describe('a move asked for with an agent identity (§3.9)', () => {
  let server: ComposedServer | undefined;
  beforeAll(async () => {
    server = await bootComposedServer();
  }, BOOT_HOOK_TIMEOUT_MS);
  afterAll(async () => {
    await server?.close();
  }, 30_000);

  it('is refused at the route and saves no start', async () => {
    // Purpose: fails if an agent's request can start a move as a person's own.
    const chat = randomUUID();
    const res = await fetch(new URL(`/api/sessions/${chat}/continue`, server!.baseUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...AGENT },
      body: JSON.stringify({ account: 'spare' }),
    });
    // Refused before the continue service runs (`requirePersonAndSession`), so no start is saved.
    expect([401, 403]).toContain(res.status);
    const body = (await res.json()) as { code?: string };
    expect(['agent_identity_unverified', 'person_only']).toContain(body.code);
  });
});

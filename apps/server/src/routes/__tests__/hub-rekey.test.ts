/**
 * The re-key routes (`hub-rekey.ts`) answer only a computer on a hub that
 * serves, and give every refusal of the re-key itself the same answer.
 */
import { generateKeyPairSync, sign } from 'node:crypto';

import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import type { ApiEnv } from '../../http/api-chain.js';
import { pinnableKey } from '../../services/core/session-relay/channel.js';
import { verifyByRawKey } from '../../services/core/session-relay/link-signature.js';
import {
  RekeyChallengeBook,
  type RekeyDeps,
} from '../../services/core/hub-relay/computer-rekey.js';
import { rekeyTranscript } from '@dorkos/shared/wire/rekey';
import { createHubRekeyRoutes } from '../hub-rekey.js';

const HUB = 'https://hub-1.example.invalid';
const key = generateKeyPairSync('ed25519').privateKey;

const rekeyed: string[] = [];

/** The hash of the new secret the computer picked: never the secret. */
const SECRET_HASH = 'h'.repeat(43);

/** A server with the routes over a hub where `mac-1` is marked to re-key. */
function serve(over: Partial<RekeyDeps> = {}, isHub = true) {
  const deps: RekeyDeps = {
    servingOrigin: () => HUB,
    challenges: new RekeyChallengeBook(),
    pinnedKeyToRekey: (id) => (id === 'mac-1' ? pinnableKey(key) : null),
    rekey: async (id) => (rekeyed.push(id), true),
    verify: verifyByRawKey,
    ...over,
  };
  // The chain parses the body before any route (`hub-link.ts`'s body rule).
  const app = new Hono<ApiEnv>();
  app.use('*', async (c, next) => {
    c.set('body', await c.req.json().catch(() => undefined));
    await next();
  });
  app.route(
    '/api/hub',
    createHubRekeyRoutes(deps, () => isHub)
  );
  return app;
}

const hub = serve();
const offHub = serve({}, false);
const notServing = serve({ servingOrigin: () => null });

/** POST `body` to one of `/api/hub`'s re-key paths. */
async function post(
  server: typeof hub,
  path: string,
  body: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; body: Record<string, string> }> {
  const res = await server.request(`/api/hub${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, string> };
}

describe('re-keying over HTTP', () => {
  it('takes a marked computer`s new secret, by hash, for a signed challenge', async () => {
    const res = await post(hub, '/relay-challenges', { v: 1, computerId: 'mac-1' });
    expect(res.status).toBe(200);
    const { challenge } = res.body as { challenge: string };
    const signature = sign(
      null,
      rekeyTranscript({ challenge, hubOrigin: HUB, computerId: 'mac-1', secretHash: SECRET_HASH }),
      key
    ).toString('base64url');
    const done = await post(hub, '/relay-secrets', {
      v: 1,
      computerId: 'mac-1',
      challenge,
      secretHash: SECRET_HASH,
      signature,
    });
    expect(done.status).toBe(200);
    expect(done.body).toEqual({ v: 1, rekeyed: true });
    expect(rekeyed).toEqual(['mac-1']);
  });

  it('gives any id a challenge alike, then refuses an unmarked computer as it does a bad signature', async () => {
    const other = generateKeyPairSync('ed25519').privateKey;
    const forUnmarked = await post(hub, '/relay-challenges', { v: 1, computerId: 'mac-2' });
    expect(forUnmarked.status).toBe(200);
    const signedBy = (computerId: string, challenge: string, by: typeof key) => ({
      v: 1,
      computerId,
      challenge,
      secretHash: SECRET_HASH,
      signature: sign(
        null,
        rekeyTranscript({ challenge, hubOrigin: HUB, computerId, secretHash: SECRET_HASH }),
        by
      ).toString('base64url'),
    });
    const unmarked = await post(
      hub,
      '/relay-secrets',
      signedBy('mac-2', forUnmarked.body.challenge ?? '', other)
    );
    const marked = await post(hub, '/relay-challenges', { v: 1, computerId: 'mac-1' });
    const badSignature = await post(
      hub,
      '/relay-secrets',
      signedBy('mac-1', marked.body.challenge ?? '', other)
    );
    expect([unmarked.status, badSignature.status]).toEqual([401, 401]);
    expect(unmarked.body).toEqual(badSignature.body);
  });

  it('answers nothing off a hub, refuses a browser, and waits while the hub does not serve', async () => {
    expect((await post(offHub, '/relay-challenges', { v: 1, computerId: 'mac-1' })).status).toBe(
      404
    );
    const fromBrowser = await post(
      hub,
      '/relay-challenges',
      { v: 1, computerId: 'mac-1' },
      { origin: HUB }
    );
    expect(fromBrowser.status).toBe(403);
    expect(
      (await post(notServing, '/relay-challenges', { v: 1, computerId: 'mac-1' })).status
    ).toBe(503);
    // Too busy to remember one more spent challenge: try again, never "link again".
    const full = {
      mint: () => ({ challenge: 'c'.repeat(43), expiresAt: 0 }),
      consume: () => 'full',
    };
    const busy = serve({ challenges: full as unknown as RekeyChallengeBook });
    const tried = await post(busy, '/relay-secrets', {
      v: 1,
      computerId: 'mac-1',
      challenge: 'c'.repeat(43),
      secretHash: SECRET_HASH,
      signature: 'd'.repeat(86),
    });
    expect(tried.status).toBe(503);
  });
});

/**
 * `POST /api/hub/relay-challenges` and `POST /api/hub/relay-secrets`: a linked
 * computer re-keying after its hub signed everyone out
 * (`services/core/hub-relay/computer-rekey.ts`).
 *
 * **It is not a signed-in caller.** Its credential is a signature by the key
 * the hub pinned when it linked, over a fresh single-use challenge, so these
 * two exact paths are exempt from the session gate, and only on a hub
 * (`services/core/auth/session-gate.ts`). Every other check the chain runs
 * still runs first: admission and Cloud's front door (`hub/hub-serving.ts`).
 * On top of those it refuses:
 *
 * - on a person's own computer (404);
 * - anything a browser sent (an `Origin` or `Sec-Fetch-Site` header), since a
 *   computer's request sends neither (403);
 * - a body over the link cap (413, `hub-link.ts`'s body rule), or one that is
 *   not a re-key request (400);
 * - every request while the hub does not serve, and a re-key while the hub
 *   has too many spent challenges to remember one more (503: try again);
 * - on the second step only: an unknown computer, one the sign-out did not
 *   mark or forgot, a wrong, expired or spent challenge, and a bad
 *   signature, all with the same 401 (`rekey_refused`). Its owner links it
 *   again. The first step answers any computer id alike, so it says nothing
 *   about which ones must re-key.
 *
 * @module routes/hub-rekey
 */
import { Hono, type Context } from 'hono';
import { problem, readJsonBody } from '@dorkos/http-kit';
import type { ApiEnv } from '../http/api-chain.js';
import { apiNotFound } from '../http/unclaimed.js';
import { currentServerRole } from '../lib/server-role.js';
import { liveServingOrigin } from '../services/core/hub-relay/index.js';
import { RekeyChallengeRequestSchema, RekeyRequestSchema } from '@dorkos/shared/wire/rekey';
import {
  answerRekey,
  liveRekeyDeps,
  type RekeyDeps,
} from '../services/core/hub-relay/computer-rekey.js';
import { verifyByRawKey } from '../services/core/session-relay/link-signature.js';

/** Whether a header a browser sends on every such request is present. */
function fromBrowser(c: Context<ApiEnv>): boolean {
  return c.req.header('origin') !== undefined || c.req.header('sec-fetch-site') !== undefined;
}

/**
 * The two re-key routes, mounted at `/api/hub`.
 *
 * @param rekey - The re-key's dependencies; the live hub's by default.
 * @param isHub - Whether this server is a hub.
 */
export function createHubRekeyRoutes(
  rekey: RekeyDeps = liveRekeyDeps(liveServingOrigin, verifyByRawKey),
  isHub: () => boolean = () => currentServerRole() === 'hub'
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();

  router.post('/relay-challenges', (c) => {
    if (!isHub()) return apiNotFound(c);
    if (fromBrowser(c)) return problem(c, 'forbidden');
    const parsed = RekeyChallengeRequestSchema.safeParse(readJsonBody(c));
    if (!parsed.success) return problem(c, 'malformed_request');
    if (!rekey.servingOrigin()) return problem(c, 'temporarily_unavailable');
    const minted = rekey.challenges.mint(parsed.data.computerId);
    c.header('Cache-Control', 'no-store');
    return c.json({
      v: 1,
      challenge: minted.challenge,
      expiresAt: new Date(minted.expiresAt).toISOString(),
    });
  });

  router.post('/relay-secrets', async (c) => {
    if (!isHub()) return apiNotFound(c);
    if (fromBrowser(c)) return problem(c, 'forbidden');
    const parsed = RekeyRequestSchema.safeParse(readJsonBody(c));
    if (!parsed.success) return problem(c, 'malformed_request');
    const outcome = await answerRekey(parsed.data, rekey);
    if (outcome.kind === 'not-serving' || outcome.kind === 'busy') {
      return problem(c, 'temporarily_unavailable');
    }
    if (outcome.kind === 'refused') return problem(c, 'rekey_refused');
    c.header('Cache-Control', 'no-store');
    return c.json({ v: 1, rekeyed: true });
  });

  return router;
}

/**
 * Hosted-community routes — the local API behind "Start a community" and "Move
 * a community here" in the app's community switcher
 * (community-host-operator-api P5). Mounted at `/api/cloud/communities` by the
 * cloud router.
 *
 * The browser talks only to these routes; this server makes every call to the
 * hosting service with the installation credential it already holds. What goes
 * back is always built from the contract client's PARSED values, field by
 * field, never from a service body, so no key the contract does not declare can
 * reach the browser through here.
 *
 * Two one-time credentials exist in this family:
 *
 * - a move's **upload token** never leaves this process. The browser sends the
 *   export here (`POST /moves`), and this server measures it, starts the move,
 *   and streams the file to the Community server itself;
 * - an **owner-claim link** reaches the browser only from `POST
 *   /:communityId/claim-link`, the one action whose job is to open it in the
 *   person's own browser. It is sent `no-store` and appears in no list, poll or
 *   start answer.
 *
 * What is left by hand (DOR-4978): the sign-in hint, starting a move, whose
 * body is the export itself, and sending its file again. Each is for the owner of this DorkOS and
 * nobody else (`routes/cloud-owner-bar.ts`, DOR-2652): it acts as the DorkOS
 * account. A write answers a plain refusal when this instance is not linked,
 * with no request leaving the machine, and a refusal the service described
 * answers 200 with its problem envelope (`cloud-write-refusals.ts`).
 *
 * @module routes/cloud-communities
 */
import { Hono } from 'hono';
import type {
  CloudCommunityMoveResponse,
  CloudCommunityRefusal,
  CloudCommunitySignInResponse,
} from '@dorkos/shared/cloud-schemas';
import { readAccountSignInOrigins, readMove } from '../services/core/cloud/hosted-communities.js';
import {
  communityMoveUploads,
  type CommunityMoveUploads,
} from '../services/core/cloud/community-move-upload.js';
import { withUpload } from '../services/core/cloud/doors/hosted-space-reads.js';
import { isCloudLinked } from '../services/core/cloud/v1-client.js';
import { problemRefusalUnlessOwner, runAccountWrite } from './cloud-owner-bar.js';
import { officialOnlyOrigin } from '../middleware/spaces-enabled.js';
import type { ApiEnv } from '../http/api-chain.js';
import { sendProblem } from '@dorkos/http-kit';
import { honoRequestFacts } from '../http/request-facts.js';
import { startHostedSpaceMove } from './cloud-community-move-http.js';
import {
  SPACE_NOT_LINKED as NOT_LINKED,
  SPACE_UNREACHABLE as UNREACHABLE,
} from '../services/core/cloud/cloud-write-refusals.js';
import { OWNER_ONLY, readFailed, writeFailed } from './cloud-communities-common.js';

/** Whether two origins name the same server, however each is spelled. */
function sameOrigin(left: string, right: string): boolean {
  try {
    return new URL(left).origin === new URL(right).origin;
  } catch {
    return false;
  }
}

/**
 * Build the routes over one upload registry. Mount them behind
 * `gateCloudCommunities` (`middleware/spaces-enabled.ts`), as `routes/cloud.ts`
 * does.
 *
 * @param uploads - Where moves' uploads run. The process-wide one by default;
 *   a test passes its own.
 */
export function createCloudCommunitiesRoutes(
  uploads: CommunityMoveUploads = communityMoveUploads
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();

  // Nothing any of these routes answers may be cached by the browser or a
  // proxy: one answer carries a claim link, and the rest describe state that a
  // reload must read fresh. Every path below this mount, the `/api` 404 too.
  router.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });

  // The list, the room check, reading and cancelling a move, the name check, and starting a
  // space, its claim link, keeping one open and reopening one are capabilities on the mount
  // (DOR-4978, `services/core/cloud/doors/cloud-domains.ts`).

  /**
   * GET /sign-in-hosts — the space servers where the linked account signs a
   * person in. Unlinked, or a service that does not serve the route yet, answers
   * `{ available: false }`, and the app keeps today's flow. A hand route: with
   * spaces off the gate lets a `GET` through for the official space but refuses
   * a `HEAD`, which the capability mount cannot tell apart (DOR-4978).
   */
  router.get('/sign-in-hosts', async (c) => {
    if (!isCloudLinked())
      return c.json({ available: false } satisfies CloudCommunitySignInResponse);
    try {
      const all = await readAccountSignInOrigins();
      // With spaces off the gate let this through for the official space alone, so the answer
      // names its server or nothing (spec `official-community-space` D5).
      const official = officialOnlyOrigin(c);
      const origins =
        all === null || official === null
          ? all
          : all.filter((origin) => sameOrigin(origin, official));
      return c.json(
        (origins === null || (official !== null && origins.length === 0)
          ? { available: false }
          : { available: true, origins }) satisfies CloudCommunitySignInResponse
      );
    } catch (error) {
      return readFailed(c, error, 'where the account signs in');
    }
  });

  /**
   * POST /moves?idempotencyKey=&name=&shortName= — start a move with the
   * export as the body. Answers once the file is here and the move exists; the
   * upload to the Community server then runs on its own.
   */
  router.post('/moves', (c) =>
    startHostedSpaceMove(c, uploads, (move) => withUpload(move, uploads))
  );

  /** PUT /moves/:moveId/file — send the export file again from the copy held here. */
  router.put('/moves/:moveId/file', async (c) => {
    const refusal = problemRefusalUnlessOwner(honoRequestFacts(c), OWNER_ONLY.move);
    if (refusal) return sendProblem(c, refusal);
    if (!isCloudLinked())
      return c.json({ ok: false, message: NOT_LINKED } satisfies CloudCommunityRefusal);
    return runAccountWrite(c, {
      kind: 'cloud.space',
      target: c.req.param('moveId'),
      input: { moveId: c.req.param('moveId') },
      reason: 'Send this space export to your DorkOS account.',
      run: async () => {
        if (!uploads.retry(c.req.param('moveId'))) {
          return c.json({
            ok: false,
            message: 'This DorkOS no longer has the file. Cancel the move and start again.',
          } satisfies CloudCommunityRefusal);
        }
        try {
          const move = await readMove(c.req.param('moveId'));
          if (move === null)
            return c.json({ ok: false, message: UNREACHABLE } satisfies CloudCommunityRefusal);
          return c.json({
            ok: true,
            move: withUpload(move, uploads),
          } satisfies CloudCommunityMoveResponse);
        } catch (error) {
          return writeFailed(c, error, 'read a move');
        }
      },
    });
  });

  return router;
}

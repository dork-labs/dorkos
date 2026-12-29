/**
 * A connected space's settings, for its Settings tab (DOR-3005):
 * `GET /api/community-connections/:ref/space/{settings,me,members,rules}`.
 *
 * Read-only, and for the person who owns this install only. On top of the connection routes'
 * owner check (`resolveCommunityOwner`, which refuses an agent's identity, a remote caller and
 * anyone but this install's owner), these refuse every caller that is not that person at the app:
 * an agent's `X-DorkOS-Agent`, an approval token, an API key or any other bearer, and a request
 * from a mini app's sandboxed frame. The four paths are fixed; the space is reached through
 * {@link SpaceSettingsReader}, which holds the connection's grant and never returns it.
 *
 * @module routes/community-space-settings
 */
import type { Context, Hono } from 'hono';
import { problem, sendProblem, type ProblemStatus } from '@dorkos/http-kit';
import type { ProblemCode } from '@dorkos/shared/problem';
import { CommunityRefSchema } from '@dorkos/shared/community-adapter';
import {
  COMMUNITY_SPACE_READS,
  COMMUNITY_SPACE_READ_SCHEMAS,
} from '@dorkos/shared/community-space-settings';
import type { ApiEnv } from '../http/api-chain.js';
import { honoRequestFacts } from '../http/request-facts.js';
import {
  RemoteConnectionAuthorizationError,
  RemoteConnectionNotFoundError,
} from '../services/communities/remote/connection-store.js';
import {
  SpaceReadRefusedError,
  type SpaceSettingsReader,
} from '../services/communities/remote/settings/index.js';
import { assessSpaceReader } from './space-owner-bar.js';

/**
 * The problem code a space's own refusal goes out as, by its status. Its
 * sentence (never the space's own text) is the `detail`; no reader branches on
 * which space refusal it was.
 */
const CODE_BY_SPACE_STATUS: Readonly<Record<SpaceReadRefusedError['status'], ProblemCode>> = {
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  423: 'conflict',
  502: 'upstream_unavailable',
  503: 'temporarily_unavailable',
};

/**
 * Add the four space settings reads to the connection routes.
 *
 * @param router - The `/api/community-connections` routes.
 * @param resolveCommunityOwner - The connection routes' owner check.
 * @param reader - Looked up per request, so building the routes reads nothing from disk.
 */
export function addSpaceSettingsRoutes(
  router: Hono<ApiEnv>,
  resolveCommunityOwner: (c: Context<ApiEnv>) => string | Response,
  reader: () => SpaceSettingsReader
): void {
  for (const read of COMMUNITY_SPACE_READS) {
    router.get(`/:ref/space/${read}`, async (c) => {
      // Nothing here, answer or refusal, is for any cache between the app and this server.
      c.header('Cache-Control', 'no-store');
      const refused = assessSpaceReader(honoRequestFacts(c));
      if (refused) return sendProblem(c, refused);
      const owner = resolveCommunityOwner(c);
      if (typeof owner !== 'string') return owner;
      const ref = CommunityRefSchema.safeParse(c.req.param('ref'));
      if (!ref.success) return problem(c, 'not_found', { detail: 'That space isn’t joined here.' });
      try {
        const result = await reader().read(ref.data, owner, read);
        return c.json(COMMUNITY_SPACE_READ_SCHEMAS[read].parse(result));
      } catch (error) {
        if (error instanceof SpaceReadRefusedError)
          return problem(c, CODE_BY_SPACE_STATUS[error.status], {
            detail: error.sentence,
            status: error.status as ProblemStatus,
          });
        if (error instanceof RemoteConnectionAuthorizationError)
          return problem(c, 'conflict', { detail: 'Reconnect this space to continue.' });
        if (error instanceof RemoteConnectionNotFoundError)
          return problem(c, 'not_found', { detail: 'That space isn’t joined here.' });
        return problem(c, 'upstream_unavailable', {
          detail: 'Can’t reach that space right now.',
        });
      }
    });
  }
}

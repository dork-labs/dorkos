/**
 * What every `/api/communities` route still written by hand shares: who is asking and about which
 * space, and the refusal a failure answers with. The rest is in `services/communities/doors`.
 *
 * @module routes/remote-community-http
 */
import type { Context } from 'hono';
import { sendProblem } from '@dorkos/http-kit';
import { CommunityRefSchema, type CommunityRef } from '@dorkos/shared/community-adapter';
import type { ApiEnv } from '../http/api-chain.js';
import { connectionNotFound, resolveCommunityOwner } from './community-problems.js';
import { spaceProblem } from '../services/communities/doors/space-access.js';
import type { CommunityRefusalAction } from '../services/communities/remote/community-refusal.js';

export { remoteEntry, remoteRoom } from '../services/communities/doors/remote-views.js';
export { verifiedConnection } from '../services/communities/doors/space-access.js';

/** What a route needs before it acts: the install's owner, and the space it names. */
export interface CommunityTarget {
  /** The owner's local author id. */
  owner: string;
  /** The connection the request names. */
  ref: CommunityRef;
}

/**
 * The owner and the space a request is about, or the refusal to answer with: the owner's bars
 * first, then a ref that is not path-safe, which answers as one that names no connection.
 *
 * @param c - The request's context.
 */
export function communityTarget(c: Context<ApiEnv>): CommunityTarget | Response {
  const owner = resolveCommunityOwner(c);
  if (typeof owner !== 'string') return owner;
  const ref = CommunityRefSchema.safeParse(c.req.param('ref'));
  if (!ref.success) return connectionNotFound(c);
  return { owner, ref: ref.data };
}

/**
 * Answer a failure with the space's refusal as a problem document, in plain words of our own,
 * without exposing adapter or credential state or anything the space wrote.
 *
 * @param c - The request's context.
 * @param error - What was thrown.
 * @param action - What the person tried, for a refusal worded about it.
 */
export function communityFailure(
  c: Context,
  error: unknown,
  action?: CommunityRefusalAction
): Response {
  return sendProblem(c, spaceProblem(error, action));
}

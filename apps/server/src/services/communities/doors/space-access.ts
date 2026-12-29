/**
 * Whether the owner's connection may do something in a space right now, and how a refusal or
 * failure from that space reads, as a problem document (DOR-4979). The `/api/communities` routes
 * and the capabilities that take over from them both use these.
 *
 * @module services/communities/doors/space-access
 */
import { problemBody, type ProblemStatus } from '@dorkos/http-kit';
import type { CommunityRef } from '@dorkos/shared/community-adapter';
import type { Problem } from '@dorkos/shared/problem';

import { logger, logError } from '../../../lib/logger.js';
import {
  communityGoneRefusal,
  communityRefusal,
  type CommunityRefusal,
  type CommunityRefusalAction,
} from '../remote/community-refusal.js';
import {
  RemoteConnectionAuthorizationError,
  RemoteConnectionNotFoundError,
} from '../remote/connection-store.js';
import { getRemotePairingService } from '../remote/state.js';
import { connectionNotFoundProblem, reconnectRequiredProblem } from './connection-problem.js';

/** The connection allows reading but not this action. */
class RemoteConnectionCapabilityError extends Error {
  constructor() {
    super('This space connection does not allow that action.');
    this.name = 'RemoteConnectionCapabilityError';
  }
}

/**
 * The connection's community was recorded deleted or taken down, so it has no capabilities left.
 * Answered as the gone refusal the Community itself gives, never as "not allowed": the app puts a
 * person's refused message back in their draft on exactly these codes (DOR-2575).
 */
class RemoteCommunityGoneError extends Error {
  constructor(readonly refusal: CommunityRefusal) {
    super(refusal.detail);
    this.name = 'RemoteCommunityGoneError';
  }
}

/**
 * The problem a failure in a space answers with: the space's refusal in plain words of our own,
 * without exposing adapter or credential state or anything the space wrote.
 *
 * @param error - What was thrown.
 * @param action - What the person tried, for a refusal worded about it.
 */
export function spaceProblem(error: unknown, action?: CommunityRefusalAction): Problem {
  if (error instanceof RemoteCommunityGoneError) return refusalProblem(error.refusal);
  if (error instanceof RemoteConnectionCapabilityError) {
    return problemBody('forbidden', { detail: 'Your access to this space doesn’t allow that.' });
  }
  if (error instanceof RemoteConnectionAuthorizationError) return reconnectRequiredProblem();
  if (error instanceof RemoteConnectionNotFoundError) return connectionNotFoundProblem();
  const refusal = communityRefusal(error, action);
  if (refusal) return refusalProblem(refusal);
  logger.warn('[Communities] A space request failed', logError(error));
  return problemBody('upstream_unavailable', {
    detail: 'The space can’t be reached right now. Try again.',
  });
}

/** One mapped space refusal, as a problem document at the status the mapping chose. */
function refusalProblem(refusal: CommunityRefusal): Problem {
  return problemBody(refusal.code, {
    detail: refusal.detail,
    status: refusal.status as ProblemStatus,
    ...(refusal.retryAfterSeconds ? { retryAfterMs: refusal.retryAfterSeconds * 1000 } : {}),
  });
}

/**
 * Refuse unless the owner's connection is verified, its community is not gone, and it grants
 * `capability`.
 *
 * @param ref - The connection.
 * @param owner - The owner's local author id.
 * @param capability - What the route is about to do.
 * @returns The connection.
 */
export async function verifiedConnection(
  ref: CommunityRef,
  owner: string,
  capability: 'read' | 'post' | 'enrollAgent' | 'stream'
) {
  const connection = await getRemotePairingService().status(ref, owner);
  if (connection.status === 'reconnect-required') throw new RemoteConnectionAuthorizationError();
  const gone = communityGoneRefusal(connection.access?.lastKnown?.lifecycle);
  if (gone) throw new RemoteCommunityGoneError(gone);
  if (!connection.access || connection.access.state !== 'verified')
    throw new Error('Space unavailable');
  if (!connection.access.effective[capability]) throw new RemoteConnectionCapabilityError();
  return connection;
}

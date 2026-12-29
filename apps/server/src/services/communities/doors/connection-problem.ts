/**
 * How a space connection's failure reads, as a problem document (DOR-4979): one fixed sentence
 * per case, never a space's own text or an error's message. A space's answer is read for its
 * status and code only, and the cause goes to the log. The connection routes and the connection
 * capabilities both answer with these.
 *
 * @module services/communities/doors/connection-problem
 */
import { problemBody } from '@dorkos/http-kit';
import type { Problem } from '@dorkos/shared/problem';

import { logger, logError } from '../../../lib/logger.js';
import {
  RemoteConnectionAuthorizationError,
  RemoteConnectionNotFoundError,
} from '../remote/connection-store.js';
import {
  RemotePairingBusyError,
  RemoteCommunityRateLimitedError,
  RemoteCommunityNameNotFoundError,
  RemoteCommunitySelectionRequiredError,
  RemoteCommunityUpgradeRequiredError,
} from '../remote/pairing-service.js';
import { PinnedOriginError } from '../remote/pinned-origin.js';

/** The `404 not_found` for a connection ref that is not path-safe or names no connection. */
export function connectionNotFoundProblem(): Problem {
  return problemBody('not_found', { detail: 'That space connection doesn’t exist.' });
}

/** The `409 reconnect_required` for a connection whose sign-in at the space ended. */
export function reconnectRequiredProblem(): Problem {
  return problemBody('reconnect_required', { detail: 'Reconnect this space to continue.' });
}

/**
 * The problem a connection's failure answers with: a pairing refusal in its own code, an address
 * that is not one, or the space being out of reach.
 *
 * @param error - What was thrown.
 */
export function connectionProblem(error: unknown): Problem {
  if (error instanceof RemotePairingBusyError) {
    // Its own code, so a client can tell "another check of this connection is in
    // flight" (keep waiting) from a real refusal: every open window polls.
    return problemBody('pairing_busy', {
      detail: 'This pairing is still finishing. Try again in a moment.',
    });
  }
  if (error instanceof RemoteCommunitySelectionRequiredError) {
    return problemBody('space_choice_required', {
      detail: 'That address has more than one space. Use one space’s own link.',
    });
  }
  if (error instanceof RemoteCommunityNameNotFoundError) {
    return problemBody('space_name_not_found', {
      detail: 'No space uses that short address there. Check the spelling.',
    });
  }
  if (error instanceof RemoteCommunityRateLimitedError) {
    // The host's own wait, passed on so the person is told how long, not left to guess.
    const { retryAfterSeconds } = error;
    return problemBody('rate_limited', {
      detail: 'This DorkOS tried that space too often. Wait, then try again.',
      ...(retryAfterSeconds !== undefined ? { retryAfterMs: retryAfterSeconds * 1000 } : {}),
    });
  }
  if (error instanceof RemoteCommunityUpgradeRequiredError) {
    return problemBody('space_server_outdated', {
      detail: 'This space’s server is too old to connect. Ask whoever runs it to update it.',
    });
  }
  if (error instanceof RemoteConnectionAuthorizationError) return reconnectRequiredProblem();
  if (error instanceof RemoteConnectionNotFoundError) return connectionNotFoundProblem();
  if (error instanceof PinnedOriginError) {
    if (error.code === 'INVALID_ORIGIN' || error.code === 'UNSAFE_ADDRESS') {
      return problemBody('invalid_request', { detail: 'Enter an accessible HTTPS space address.' });
    }
    logger.warn('[Communities] A space refused a connection request', { code: error.code });
    return problemBody('upstream_unavailable', {
      detail: 'The space couldn’t finish connecting. Try again.',
    });
  }
  logger.warn('[Communities] A space connection failed', logError(error));
  return problemBody('upstream_unavailable', {
    detail: 'The space can’t be reached right now. Try again.',
  });
}

/**
 * What a change to chatting from the web answers first (`http.precheck: 'session-relay'`): the
 * `/api` 404 on a hub and while the experiment is off, as the hand routes beside it answer
 * (`routes/session-relay.ts`).
 *
 * @module routes/session-relay-precheck
 */
import { problemBody } from '@dorkos/http-kit';
import type { Problem } from '@dorkos/shared/problem';

import { API_NOT_FOUND_DETAIL } from '../http/problems/api-not-found.js';
import { currentServerRole } from '../lib/server-role.js';
import { sessionRelayEnabled } from '../services/core/session-relay/index.js';

/** Where chatting from the web stands, as its precheck asks. */
interface SessionRelaySwitch {
  /** Whether this server is a hub. */
  readonly isHub: () => boolean;
  /** Whether the experiment is on. */
  readonly enabled: () => boolean;
}

/**
 * The `/api` 404 for a change to chatting from the web, on a hub and while the experiment is off.
 *
 * @param relay - Where it stands; this server's own by default.
 * @returns The `404`, or `undefined` to go on.
 */
export function sessionRelayRefusal(
  relay: SessionRelaySwitch = {
    isHub: () => currentServerRole() === 'hub',
    enabled: sessionRelayEnabled,
  }
): Problem | undefined {
  if (!relay.isHub() && relay.enabled()) return undefined;
  return problemBody('not_found', { detail: API_NOT_FOUND_DETAIL });
}

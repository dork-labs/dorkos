/**
 * The places a home's connection to a computer has open at once (spec
 * `space-computer-contract` §4.8): the 16 home requests, the control lane
 * outside them, and the streams.
 *
 * **The control lane** carries `rules.put` and `rules.drop` (and, from later
 * steps, `turn.stop`, `agent.pause`, `agent.resume`). Its requests are never
 * counted against the 16, so a stricter rules change still goes out while
 * every place is taken. Its ids start with {@link CONTROL_ID_PREFIX}; no other
 * request's do.
 *
 * @module services/core/hub-relay/connection-lanes
 */
import {
  SESSION_RELAY_MAX_INFLIGHT_REQUESTS,
  SESSION_RELAY_MAX_OPEN_STREAMS,
  missingRelayFeature,
  type RelayError,
  type RelayRequest,
} from '@dorkos/shared/session-relay';
import { REMOTE_MAX_OPEN_READS } from '@dorkos/shared/wire/reads';
import type { OpenStream } from './connection-types.js';
import { RELAY_COMPUTER_OFFLINE, RELAY_HUB_BUSY } from './relay-call-errors.js';

/** Which lane a request goes on. */
export type RequestLane = 'request' | 'control';

/** The first letter of every control-lane request id. */
export const CONTROL_ID_PREFIX = 'c';

/**
 * Whether the 16 home requests are all out. Control-lane requests are not
 * counted.
 *
 * @param openIds - The ids of every request waiting for its answer.
 */
export function homeRequestsFull(openIds: Iterable<string>): boolean {
  let open = 0;
  for (const id of openIds) if (!id.startsWith(CONTROL_ID_PREFIX)) open += 1;
  return open >= SESSION_RELAY_MAX_INFLIGHT_REQUESTS;
}

/**
 * Whether another stream may open. Reads answered in parts have
 * {@link REMOTE_MAX_OPEN_READS} places of their own, on top of the
 * {@link SESSION_RELAY_MAX_OPEN_STREAMS} every other stream (a chat's, raw or
 * not, and a list watch) shares as on any connection, so neither starves the
 * other and the hub's chat view keeps all of its places.
 *
 * @param streams - The streams open now.
 * @param answered - Whether it is a read answered in parts.
 */
export function roomForStream(streams: Iterable<OpenStream>, answered: boolean): boolean {
  let reads = 0;
  let all = 0;
  for (const stream of streams) {
    all += 1;
    if (stream.answered) reads += 1;
  }
  if (answered) return reads < REMOTE_MAX_OPEN_READS;
  return all - reads < SESSION_RELAY_MAX_OPEN_STREAMS;
}

/**
 * Why a request cannot go out now, or `null` when it can.
 *
 * @param open - Whether the channel is open.
 * @param features - What the computer's hello named.
 * @param request - The request.
 * @param atCap - Whether its lane is full.
 */
export function requestRefusal(
  open: boolean,
  features: readonly string[],
  request: RelayRequest,
  atCap: boolean
): RelayError | null {
  if (!open) return RELAY_COMPUTER_OFFLINE;
  const feature = missingRelayFeature(features, request);
  if (feature) {
    return {
      status: 501,
      code: 'needs_update',
      feature,
      message: 'This computer needs an update for that.',
    };
  }
  return atCap ? RELAY_HUB_BUSY : null;
}

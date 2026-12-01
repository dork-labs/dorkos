/**
 * The refusals a home's request to a computer ends with (B1, DOR-2944): what
 * `HubComputerConnection.request` and `openStream` answer when the computer
 * cannot, or did not, answer.
 *
 * @module services/core/hub-relay/relay-call-errors
 */
import type { RelayError } from '@dorkos/shared/session-relay';

/** The computer is not connected, or the connection ended before an answer. */
export const RELAY_COMPUTER_OFFLINE: RelayError = {
  status: 503,
  code: 'internal',
  message: 'This computer is not connected right now.',
};

/** The computer did not answer in time. */
export const RELAY_TIMED_OUT: RelayError = {
  status: 504,
  code: 'internal',
  message: 'This computer did not answer in time.',
};

/** Too many requests or streams already open on this connection. */
export const RELAY_HUB_BUSY: RelayError = {
  status: 429,
  code: 'rate_limited',
  message: 'Too many requests at once. Try again in a moment.',
};

/** The request was too large to relay. */
export const RELAY_REQUEST_TOO_LARGE: RelayError = {
  status: 413,
  code: 'invalid',
  message: 'That request is too large to relay.',
};

/** The computer's answer did not match what was asked. */
export const RELAY_BAD_ANSWER: RelayError = {
  status: 502,
  code: 'internal',
  message: 'This computer sent an answer that could not be read.',
};

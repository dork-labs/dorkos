/**
 * The fixed sentences the chat-connection setup reads and removal refuse with, and the
 * refusal table the capability mount answers them from (DOR-4978). The hand
 * routes that stay (`routes/relay-adapters.ts` and its neighbours) read the
 * same sentences through `routes/relay-problems.ts`, so a read says the same
 * thing whichever way it is served.
 *
 * Imports nothing but types, so the mount's refusal table can load it.
 *
 * @module services/relay/setup-reads/relay-setup-words
 */
import type { ProblemCode } from '@dorkos/shared/problem';

/** A connection id that names no connection. */
export const CONNECTION_NOT_FOUND = 'That connection doesn’t exist.';

/** A chat route id that names no chat route. */
export const BINDING_NOT_FOUND = 'That chat route doesn’t exist.';

/** The chat routes' store or router isn't up yet. */
export const BINDINGS_STARTING = 'Chat routes aren’t ready yet. Try again soon.';

/** One refusal: its problem code and its fixed sentence. */
interface RelaySetupRefusal {
  readonly code: ProblemCode;
  readonly detail: string;
}

/** The setup reads' tool codes, each with the hand route's problem code and sentence. */
export const RELAY_SETUP_TOOL_REFUSALS: Readonly<Record<string, RelaySetupRefusal>> = {
  RELAY_CONNECTION_NOT_FOUND: { code: 'not_found', detail: CONNECTION_NOT_FOUND },
  RELAY_CHAT_ROUTE_NOT_FOUND: { code: 'not_found', detail: BINDING_NOT_FOUND },
  RELAY_CHAT_ROUTES_STARTING: { code: 'temporarily_unavailable', detail: BINDINGS_STARTING },
  RELAY_KINDS_FAILED: { code: 'internal_error', detail: 'Couldn’t list connections. Try again.' },
  // Removing a connection (`relay-connection-removal.ts`) keeps the hand route's sentences.
  RELAY_CONNECTION_BUILT_IN: {
    code: 'invalid_request',
    detail: 'A built-in connection can’t be removed. Turn it off instead.',
  },
  RELAY_CONNECTION_REMOVE_FAILED: {
    code: 'internal_error',
    detail: 'Couldn’t remove that connection. Try again.',
  },
};

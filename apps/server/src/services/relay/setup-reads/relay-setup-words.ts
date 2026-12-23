/**
 * The fixed sentences the chat-connection setup reads and removal refuse with, and the
 * refusal table the capability mount answers them from (DOR-4978). The hand
 * routes that stay (`routes/relay-adapters.ts` and its neighbours) read the
 * same sentences through `routes/relay-problems.ts`, so a read says the same
 * thing whichever way it is served.
 *
 * Imports nothing but types and the message doors' table, which imports only types, so the
 * mount's refusal table can load it.
 *
 * @module services/relay/setup-reads/relay-setup-words
 */
import type { AdapterErrorCode } from '../adapter-error.js';
import { RELAY_BUS_TOOL_REFUSALS, type RelayBusRefusal } from '../bus-doors/relay-bus-words.js';

/** A connection id that names no connection. */
const CONNECTION_NOT_FOUND = 'That connection doesn’t exist.';

/** A chat route id that names no chat route. */
export const BINDING_NOT_FOUND = 'That chat route doesn’t exist.';

/** The chat routes' store or router isn't up yet. */
export const BINDINGS_STARTING = 'Chat routes aren’t ready yet. Try again soon.';

/** The longest connection name the sheet shows before cutting it. */
const MAX_SHOWN_NAME = 40;

/**
 * A connection's name as the sheet shows it: quoted and cut short, since an
 * agent may have chosen it (Security, #3401 Should 2).
 *
 * @param name - The connection's label or type name.
 */
export function quotedName(name: string): string {
  const flat = name.replace(/\s+/g, ' ').trim();
  const cut = flat.length > MAX_SHOWN_NAME ? `${flat.slice(0, MAX_SHOWN_NAME - 1)}…` : flat;
  return `“${cut}”`;
}

/** One refusal: its problem code and its fixed sentence. */
type RelaySetupRefusal = RelayBusRefusal;

/**
 * The problem each adapter refusal answers with (DOR-4979), on the hand routes
 * (`routes/relay-adapter-http.ts`) and the mount alike: one code and one
 * fixed sentence, never the error's own message, which can name a field, a
 * value or another connection. That message goes to the log. Total by type,
 * so a new adapter code cannot reach a response without one.
 */
export const ADAPTER_REFUSALS: Readonly<Record<AdapterErrorCode, RelaySetupRefusal>> = {
  DUPLICATE_ID: {
    code: 'connection_id_taken',
    detail: 'A connection with that name already exists. Choose another name.',
  },
  NOT_FOUND: { code: 'not_found', detail: 'That connection doesn’t exist.' },
  UNKNOWN_TYPE: { code: 'invalid_request', detail: 'DorkOS doesn’t know that kind of connection.' },
  MULTI_INSTANCE_DENIED: {
    code: 'invalid_request',
    detail: 'This kind of connection can be added only once.',
  },
  REMOVE_BUILTIN_DENIED: {
    code: 'invalid_request',
    detail: 'A built-in connection can’t be removed. Turn it off instead.',
  },
  // A config its schema refuses — a webhook aimed at a DorkOS address among
  // them (DOR-2432). The caller's mistake; the log names which rule.
  INVALID_CONFIG: {
    code: 'invalid_request',
    detail: 'Check this connection’s settings, then save again.',
  },
  NO_AGENT_RUNTIMES: {
    code: 'internal_error',
    detail: 'DorkOS couldn’t start this connection. Restart DorkOS, then try again.',
  },
  // Saved, but its start failed: fixing the token and turning it on is the way out.
  START_FAILED: {
    code: 'connection_saved_not_started',
    detail: 'Saved, but couldn’t connect. Check the token, then turn it on.',
  },
  // What the owner confirmed no longer matches the connection (DOR-3271).
  CONFIRMATION_STALE: {
    code: 'precondition_failed',
    detail: 'This connection changed since you looked. Check it, then confirm again.',
  },
};

/**
 * The tool code a capability refuses an adapter refusal with, so the mount answers it from
 * {@link ADAPTER_REFUSALS}, the same code and sentence as the hand routes.
 *
 * @param code - The adapter refusal's code.
 */
export function adapterToolCode(code: AdapterErrorCode): string {
  return `RELAY_ADAPTER_${code}`;
}

/** The setup reads' tool codes, each with the hand route's problem code and sentence. */
export const RELAY_SETUP_TOOL_REFUSALS: Readonly<Record<string, RelaySetupRefusal>> = {
  // Relay's message and connection doors (DOR-4978), carried here so the mount's table needs no line.
  ...RELAY_BUS_TOOL_REFUSALS,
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
  // Turning a connection back on and taking back a confirm (`relay-connection-switches.ts`).
  RELAY_CONNECTION_ENABLE_FAILED: {
    code: 'internal_error',
    detail: 'Couldn’t turn that connection on. Try again.',
  },
  RELAY_CONFIRM_WITHDRAW_FAILED: {
    code: 'internal_error',
    detail: 'Couldn’t confirm that setting. Try again.',
  },
  ...Object.fromEntries(
    Object.entries(ADAPTER_REFUSALS).map(([code, refusal]) => [
      adapterToolCode(code as AdapterErrorCode),
      refusal,
    ])
  ),
};

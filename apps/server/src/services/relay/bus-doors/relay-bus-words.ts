/**
 * The fixed sentences Relay's message and connection doors refuse with, and the
 * refusal table the capability mount answers them from (DOR-4978): the codes and
 * sentences their hand routes had, kept. The setup reads' table (`../setup-reads/relay-setup-words.ts`) spreads
 * this one in, so the mount's own table needs no line for it.
 *
 * Imports nothing but types and the connection writes' own table, so the mount's refusal table
 * can load it.
 *
 * @module services/relay/bus-doors/relay-bus-words
 */
import type { ProblemCode } from '@dorkos/shared/problem';
import { CONNECTION_WRITE_TOOL_REFUSALS } from './relay-connection-write-words.js';

/** Every sentence the doors refuse with, as the hand routes said it. */
const RELAY_BUS_SENTENCES = {
  /**
   * Relay is off or did not start: the `/api` 404's own sentence (`http/problems/api-not-found.ts`),
   * kept word for word, as the paths answered with their hand routes unmounted.
   */
  relayOff: 'This server has no API route at that path.',
  /** This server keeps no delivery traces. */
  tracingOff: 'Delivery tracing is off here.',
  noTrace: 'No trace for that message.',
  noMessage: 'That message doesn’t exist.',
  noReceipt: 'No delivery status for that message.',
  receiptsUnavailable: 'Delivery status isn’t available right now. Try again soon.',
  exchangesFailed: 'Couldn’t list message exchanges. Try again.',
  reservedAddress: 'DorkOS manages that address. Use one outside its own prefixes.',
  noMailbox: 'That address has no mailbox.',
  mailboxReadFailed: 'Couldn’t read that inbox. Try again.',
  /** The `/api` chain's own sentence for an unexpected error, as the hand route answered. */
  mailboxRemoveBroke: 'DorkOS hit an error. It’s in the server log.',
  chatRoutePaused: 'This chat route is paused. Resume it to run a test.',
  chatRouteTestFailed: 'Couldn’t test that chat route. Try again.',
  registerFailed: 'Couldn’t register that address. Check it, then try again.',
  reloadFailed: 'Couldn’t reload connections. Try again.',
  noConnection: 'That connection doesn’t exist.',
  turnOffFailed: 'Couldn’t turn that connection off. Try again.',
  turnOnFailed: 'Couldn’t turn that connection on. Try again.',
  /** The adapter refusal `NO_AGENT_RUNTIMES`, as `routes/relay-adapter-http.ts` words it. */
  noRuntimes: 'DorkOS couldn’t start this connection. Restart DorkOS, then try again.',
} as const;

/** One refusal: its problem code, its fixed sentence and, for one, the fields it carries. */
export interface RelayBusRefusal {
  readonly code: ProblemCode;
  readonly detail: string;
  /** Other fixed sentences it may say under this code. */
  readonly alsoSays?: readonly string[];
  /** The refusal's own extension members, read from what the handler threw. */
  readonly extensions?: (payload: unknown) => Readonly<Record<string, unknown>> | undefined;
}

const S = RELAY_BUS_SENTENCES;

/**
 * The prefixes a reserved address may not start with, as the handler threw them: the
 * hand route sent them beside its sentence as `reservedPrefixes`.
 *
 * @param payload - What the handler threw.
 */
function reservedPrefixes(payload: unknown): Readonly<Record<string, unknown>> | undefined {
  const prefixes = (payload as { reservedPrefixes?: unknown } | null)?.reservedPrefixes;
  if (!Array.isArray(prefixes) || !prefixes.every((p) => typeof p === 'string')) return undefined;
  return { reservedPrefixes: [...prefixes] };
}

/** The doors' tool codes, each with the hand route's problem code and sentence. */
export const RELAY_BUS_TOOL_REFUSALS: Readonly<Record<string, RelayBusRefusal>> = {
  RELAY_OFF: { code: 'not_found', detail: S.relayOff },
  RELAY_TRACING_OFF: { code: 'not_found', detail: S.tracingOff },
  RELAY_NO_TRACE: { code: 'not_found', detail: S.noTrace },
  RELAY_MESSAGE_NOT_FOUND: { code: 'not_found', detail: S.noMessage },
  RELAY_NO_RECEIPT: { code: 'not_found', detail: S.noReceipt },
  RELAY_RECEIPTS_UNAVAILABLE: { code: 'temporarily_unavailable', detail: S.receiptsUnavailable },
  RELAY_EXCHANGES_FAILED: { code: 'internal_error', detail: S.exchangesFailed },
  RELAY_ADDRESS_RESERVED: {
    code: 'reserved_subject',
    detail: S.reservedAddress,
    extensions: reservedPrefixes,
  },
  RELAY_REGISTER_FAILED: { code: 'invalid_request', detail: S.registerFailed },
  RELAY_MAILBOX_NOT_FOUND: { code: 'not_found', detail: S.noMailbox },
  RELAY_MAILBOX_READ_FAILED: { code: 'internal_error', detail: S.mailboxReadFailed },
  RELAY_MAILBOX_REMOVE_BROKE: { code: 'internal_error', detail: S.mailboxRemoveBroke },
  RELAY_CHAT_ROUTE_PAUSED: { code: 'chat_route_paused', detail: S.chatRoutePaused },
  RELAY_CHAT_ROUTE_TEST_FAILED: { code: 'internal_error', detail: S.chatRouteTestFailed },
  RELAY_RELOAD_FAILED: { code: 'internal_error', detail: S.reloadFailed },
  RELAY_TURN_OFF_NOT_FOUND: { code: 'not_found', detail: S.noConnection },
  RELAY_TURN_OFF_FAILED: { code: 'internal_error', detail: S.turnOffFailed },
  RELAY_TURN_ON_NOT_FOUND: { code: 'not_found', detail: S.noConnection },
  RELAY_TURN_ON_NO_RUNTIMES: { code: 'internal_error', detail: S.noRuntimes },
  RELAY_TURN_ON_FAILED: { code: 'internal_error', detail: S.turnOnFailed },
  // Testing, adding and saving a connection, and confirming its settings (DOR-4978).
  ...CONNECTION_WRITE_TOOL_REFUSALS,
};

/**
 * The lock identity a protected source's queue row was written under, as plain
 * data on the row (`enqueued_by`), so generic recovery can leave such a row
 * alone without reading the receipts table (spec `turns-survive-restarts`
 * §4.7, T11b, F85).
 *
 * Every version that queued a protected source wrote its row as
 * `system:<sourceKind>`, and since T11b no version writes one: a row left is
 * an earlier version's, waiting for the boot upgrade to move it to a run. Its
 * text is only a placeholder, so it must never run as an ordinary turn.
 *
 * @module services/session/message-dispatcher/private-source-row
 */

/** The four protected source kinds, as a queue row's lock identity names them. */
export const PRIVATE_SOURCE_ROW_KINDS = [
  'connector_event',
  'connector_agent_request',
  'room_handoff_terminal',
  'document_event_batch',
] as const;

/** One of {@link PRIVATE_SOURCE_ROW_KINDS}. */
export type PrivateSourceRowKind = (typeof PRIVATE_SOURCE_ROW_KINDS)[number];

const ROW_IDS = new Set(PRIVATE_SOURCE_ROW_KINDS.map((kind) => privateSourceRowId(kind)));

/**
 * The lock identity a protected source's queue row is written under.
 *
 * @param kind - The source's kind.
 */
export function privateSourceRowId(kind: PrivateSourceRowKind): `system:${PrivateSourceRowKind}` {
  return `system:${kind}`;
}

/**
 * Whether a queue row is a protected source's placeholder, by who queued it.
 *
 * @param enqueuedBy - The row's lock identity.
 */
export function isPrivateSourceRow(enqueuedBy: string): boolean {
  return ROW_IDS.has(enqueuedBy as `system:${PrivateSourceRowKind}`);
}

/**
 * Where a record came from: the computer that reported it (security M1).
 *
 * Only server code builds one, and a writer accepts only a value built here,
 * compared by identity, never by its fields: the brand exists only at the type
 * level, and there is no schema, so no parsed frame can ever be one. This Mac's
 * one local value is minted by the in-process sink (`runs/run-bindings.ts`).
 * Over the wire (W14) the receiver will build `{kind:'computer', computerId}`
 * from the authenticated connection.
 *
 * @module services/runs/records/from
 */

declare const recordFromBrand: unique symbol;

/** A computer a record came from. Only the local one exists today. */
export type RecordFrom = { readonly kind: 'local'; readonly [recordFromBrand]: true };

/** The one local value, made on first mint and never exported. */
let local: RecordFrom | undefined;

/**
 * This computer, as its in-process sink reports it. Every call answers the
 * same value.
 */
export function mintLocalRecordFrom(): RecordFrom {
  local ??= Object.freeze({ kind: 'local' }) as RecordFrom;
  return local;
}

/**
 * Whether a source is this Mac's own in-process sink, by identity, never by
 * its fields (security S11): what decides a Mac-only branch.
 *
 * @param from - A source that already passed {@link isMintedRecordFrom}.
 */
export function isLocalRecordFrom(from: RecordFrom): boolean {
  return local !== undefined && from === local;
}

/**
 * Whether a value is the source minted here, by identity, and not a look-alike.
 *
 * @param from - What the caller passed.
 */
export function isMintedRecordFrom(from: unknown): from is RecordFrom {
  return local !== undefined && from === local;
}

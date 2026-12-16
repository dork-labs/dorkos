/**
 * Where a record came from: the computer that reported it (security M1).
 *
 * Only server code builds one, and a writer accepts only a value built here,
 * compared by identity, never by its fields: the brand exists only at the type
 * level, and there is no schema, so no parsed frame can ever be one. This Mac's
 * one local value is minted by the in-process sink (`runs/run-bindings.ts`).
 * Another computer's is minted by the wire receiver (`runs/wire-receipts/`,
 * step W14) from the proven connection's computer record and the report's
 * boot, never from a field of the report.
 *
 * @module services/runs/records/from
 */

declare const recordFromBrand: unique symbol;

/** A computer a record came from: this Mac's own sink, or another computer's boot. */
export type RecordFrom =
  | { readonly kind: 'local'; readonly [recordFromBrand]: true }
  | {
      readonly kind: 'computer';
      /** Its computer record, `dork:host:` and a ULID. */
      readonly hostId: string;
      /** The boot that made the record. */
      readonly bootId: string;
      readonly [recordFromBrand]: true;
    };

/** Another computer's source. See {@link RecordFrom}. */
export type ComputerRecordFrom = Extract<RecordFrom, { kind: 'computer' }>;

/** The one local value, made on first mint and never exported. */
let local: RecordFrom | undefined;

/** Every other computer's source minted here, so a look-alike is never one. */
const minted = new WeakSet<object>();

/**
 * This computer, as its in-process sink reports it. Every call answers the
 * same value.
 */
export function mintLocalRecordFrom(): RecordFrom {
  local ??= Object.freeze({ kind: 'local' }) as RecordFrom;
  return local;
}

/**
 * Another computer, as the wire receiver proved it. Only the receiver calls
 * this, with the connection's computer record and the report's boot.
 *
 * @param hostId - The proven computer record's id.
 * @param bootId - The boot the report names.
 */
export function mintComputerRecordFrom(hostId: string, bootId: string): ComputerRecordFrom {
  const from = Object.freeze({ kind: 'computer', hostId, bootId }) as ComputerRecordFrom;
  minted.add(from);
  return from;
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
 * Whether a value is a source minted here, by identity, and not a look-alike.
 *
 * @param from - What the caller passed.
 */
export function isMintedRecordFrom(from: unknown): from is RecordFrom {
  if (local !== undefined && from === local) return true;
  return typeof from === 'object' && from !== null && minted.has(from);
}

/**
 * The proof that a capability call came from an agent computer over its proven
 * channel (spec `space-computer-contract` §5.3, step W12, DOR-5291; Security
 * K1).
 *
 * The home's call server builds one per call from the connection itself: the
 * computer's record id and boot, and whether the space's owner linked it, read
 * from the record at that call. Nothing in it comes from the frame. The gate
 * reads it to apply the wire table (`wire-table.ts`) and to name the computer
 * in the audit.
 *
 * A proof is a frozen object this module made: {@link isWireComputerProof}
 * answers true only for one {@link mintWireComputerProof} returned, so a plain
 * object of the same shape, however it reached a context, is no proof.
 *
 * @module services/core/capabilities/wire/wire-proof
 */

/** Who called, as the home's own record of the proven channel says. */
export interface WireComputerProof {
  /** The computer record's id, `dork:host:` and a ULID. */
  readonly hostId: string;
  /** The boot the channel's first status named. */
  readonly bootId: string;
  /** Whether the space's owner linked the computer, read from the record at this call. */
  readonly ownerLinked: boolean;
}

/** Every proof this module made, and nothing else. */
const minted = new WeakSet<object>();

/**
 * Make the proof for one call. Only the home's call server calls this, with
 * facts it read from the connection and the record.
 *
 * @param facts - The computer, its boot and whether the owner linked it.
 */
export function mintWireComputerProof(facts: WireComputerProof): WireComputerProof {
  const proof = Object.freeze({
    hostId: facts.hostId,
    bootId: facts.bootId,
    ownerLinked: facts.ownerLinked,
  });
  minted.add(proof);
  return proof;
}

/**
 * Whether a value is a proof this module made.
 *
 * @param value - What a context carries.
 */
export function isWireComputerProof(value: unknown): value is WireComputerProof {
  return typeof value === 'object' && value !== null && minted.has(value);
}

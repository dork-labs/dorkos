/**
 * Who owns a run on another computer (spec `space-computer-contract` §6.5):
 * that computer's boot, written on the run as `host:<record ULID>:<boot ULID>`.
 *
 * This file is the only place that string is built or compared (architect's
 * ruling on W12 and W14): every reader asks {@link isOwnedBy} or
 * {@link isOwnedByHost} rather than splitting the string itself, so a
 * malformed value can never be read as some computer's.
 *
 * @module services/runs/wire-receipts/remote-owner
 */

/** A computer record's id: `dork:host:` and its ULID. */
const HOST_REF = /^dork:host:([0-9A-HJKMNP-TV-Z]{26})$/;

/** A boot's ULID. */
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** What every remote owner starts with. */
const PREFIX = 'host:';

/**
 * The owner a run on another computer carries: that computer's record and boot.
 *
 * @param hostId - The computer record's id, `dork:host:` and a ULID.
 * @param bootId - The boot's ULID.
 * @throws When either is not that shape: nothing malformed becomes an owner.
 */
export function remoteRunOwner(hostId: string, bootId: string): string {
  const host = HOST_REF.exec(hostId)?.[1];
  if (host === undefined || !ULID.test(bootId)) {
    throw new Error('A remote run owner needs a computer record id and a boot id.');
  }
  return `${PREFIX}${host}:${bootId}`;
}

/**
 * Whether a run's owner is another computer's boot, whichever.
 *
 * @param owner - The run's `ownerEpoch`.
 * @internal Exported for testing.
 */
export function isRemoteRunOwner(owner: string | null): boolean {
  return owner !== null && owner.startsWith(PREFIX);
}

/**
 * Whether a run is owned by exactly this computer's boot.
 *
 * @param owner - The run's `ownerEpoch`.
 * @param hostId - The computer record's id.
 * @param bootId - The boot's ULID.
 */
export function isOwnedBy(owner: string | null, hostId: string, bootId: string): boolean {
  if (owner === null) return false;
  try {
    return owner === remoteRunOwner(hostId, bootId);
  } catch {
    return false;
  }
}

/**
 * Whether a run is owned by any boot of this computer.
 *
 * @param owner - The run's `ownerEpoch`.
 * @param hostId - The computer record's id.
 */
export function isOwnedByHost(owner: string | null, hostId: string): boolean {
  const host = HOST_REF.exec(hostId)?.[1];
  if (owner === null || host === undefined) return false;
  const rest = owner.slice(`${PREFIX}${host}:`.length);
  return owner.startsWith(`${PREFIX}${host}:`) && ULID.test(rest);
}

/**
 * The computer record a remote owner names, as its `dork:host:` reference, or
 * `null` for an owner that is not exactly one: what a run's stop or answer is
 * routed by (W16), read here so nothing else splits the string.
 *
 * @param owner - The run's `ownerEpoch`.
 */
export function hostOfRemoteOwner(owner: string | null): string | null {
  const match =
    owner === null ? null : /^host:([0-9A-HJKMNP-TV-Z]{26}):([0-9A-HJKMNP-TV-Z]{26})$/.exec(owner);
  return match ? `dork:host:${match[1]}` : null;
}

/**
 * The boot a remote owner names, or `null` for an owner that is not exactly
 * one: what `isLive` compares with the computer's latest status (W17).
 *
 * @param owner - The run's `ownerEpoch`.
 */
export function bootOfRemoteOwner(owner: string | null): string | null {
  const match =
    owner === null ? null : /^host:[0-9A-HJKMNP-TV-Z]{26}:([0-9A-HJKMNP-TV-Z]{26})$/.exec(owner);
  return match ? match[1]! : null;
}

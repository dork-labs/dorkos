/**
 * Parse a `dorkos.json` sidecar DorkOS fetched, from a remote or a local
 * marketplace, the one lenient way both readers share.
 *
 * @module services/marketplace/sources/read-sidecar
 */
import { parseDorkosSidecar, type DorkosSidecar } from '@dorkos/marketplace';
import type { Logger } from '@dorkos/shared/logger';

/**
 * What reading a marketplace's `dorkos.json` found: the sidecar, none at all
 * (a valid marketplace without one), or one DorkOS could not read this time
 * (a network failure, a server error, too large, invalid). Only `unreadable`
 * says nothing about what the marketplace marks (DOR-3069).
 */
export type SidecarRead =
  { kind: 'found'; sidecar: DorkosSidecar } | { kind: 'absent' } | { kind: 'unreadable' };

/** The sidecar a read found, or `null`, for callers that need no more. */
export function sidecarOf(read: SidecarRead): DorkosSidecar | null {
  return read.kind === 'found' ? read.sidecar : null;
}

/** A parsed sidecar as a read: an invalid one could not be read. */
export function readOf(sidecar: DorkosSidecar | null): SidecarRead {
  return sidecar ? { kind: 'found', sidecar } : { kind: 'unreadable' };
}

/**
 * Parse a fetched sidecar leniently: a bad security-release mark is dropped
 * and logged, never the whole sidecar (DOR-3069). Anything else invalid still
 * drops the sidecar, as before.
 *
 * @param raw - The sidecar's text.
 * @param marketplaceName - The source it came from, for the log.
 * @param label - `dorkos.json` or `local dorkos.json`, for the log.
 * @param logger - Where a dropped sidecar or mark is reported.
 * @returns The sidecar, or `null` when it is invalid.
 */
export function parseFetchedSidecar(
  raw: string,
  marketplaceName: string,
  label: string,
  logger: Logger
): DorkosSidecar | null {
  const parsed = parseDorkosSidecar(raw, { lenient: true });
  if (!parsed.ok) {
    logger.warn(`package-fetcher: ${label} parse failed`, { marketplaceName, error: parsed.error });
    return null;
  }
  if (parsed.dropped) {
    logger.warn(`package-fetcher: ${label} had bad security release marks`, {
      marketplaceName,
      dropped: parsed.dropped,
    });
  }
  return parsed.sidecar;
}

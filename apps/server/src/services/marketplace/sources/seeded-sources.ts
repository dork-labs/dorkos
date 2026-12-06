/**
 * The public marketplaces DorkOS ships with, and the test for whether a source
 * is one of them.
 *
 * The source manager seeds these on first run. Install telemetry sends a
 * package's names as written only when it came from one of them, matched by
 * name AND address (DOR-4993): anyone can remove a default and add their own
 * source under the same name, pointing at a private repository, and that
 * source's names must not leave as written.
 *
 * @module services/marketplace/sources/seeded-sources
 */
import { DORKOS_MARKETPLACE_SOURCE_NAME } from '@dorkos/marketplace';
import { links } from '@dorkos/shared/links';

/** A public marketplace DorkOS ships with: its seeded name and address. */
export interface SeededSource {
  /** The name it is seeded under in `marketplaces.json`. */
  name: string;
  /** The git address it is seeded with. */
  source: string;
}

/** The public marketplaces DorkOS ships with, in the order they are seeded. */
export const SEEDED_SOURCES: readonly SeededSource[] = [
  { name: DORKOS_MARKETPLACE_SOURCE_NAME, source: links.marketplaceRepo },
  {
    name: 'claude-plugins-official',
    source: 'https://github.com/anthropics/claude-plugins-official',
  },
];

/**
 * A git address in one comparable spelling: trimmed, lowercased, without a
 * trailing `/` or `.git`. So `https://github.com/Dork-Labs/marketplace.git/`
 * and `https://github.com/dork-labs/marketplace` compare equal.
 *
 * @param address - The address as configured.
 */
export function normalizeSourceAddress(address: string): string {
  return address
    .trim()
    .toLowerCase()
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
    .replace(/\/+$/, '');
}

/**
 * True when a source is one of {@link SEEDED_SOURCES}: the exact seeded name
 * (no case folding, no trimming) and the same address once normalized. A source
 * with no known address is never public.
 *
 * @param name - The source's configured name.
 * @param address - The source's configured address, when known.
 */
export function isSeededPublicSource(name: string, address: string | undefined): boolean {
  if (address === undefined) return false;
  const normalized = normalizeSourceAddress(address);
  return SEEDED_SOURCES.some(
    (seeded) => seeded.name === name && normalizeSourceAddress(seeded.source) === normalized
  );
}

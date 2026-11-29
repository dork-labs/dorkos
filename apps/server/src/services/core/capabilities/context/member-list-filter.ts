/**
 * The member filter every list takes (spec `member-checks` §7.4), and the catalog
 * as one caller is shown it. The catalog's readers ask `registry.catalogSeenBy`; the
 * tool-list builders take a {@link MemberListFilter} as a required argument, so a
 * builder that forgets it does not compile. The filter is made by `memberListFilter`
 * in `../registry.ts`, beside the role check, the only place its no-filter value is
 * made (an agent computer, §5.3).
 *
 * @module services/core/capabilities/context/member-list-filter
 */
import type { CapabilityCatalog } from '@dorkos/shared/capabilities';
import type { PermissionAreaId } from '@dorkos/shared/permissions';
import type { ListedAction } from '../../member-checks/member-gate.js';
import { computeCatalogVersion } from '../catalog/version.js';

export type { CapabilityCallerFacts } from '../../member-checks/member-gate.js';

declare const offGate: unique symbol;

/**
 * What a list may show this caller: the member's view, or every action where the
 * member gate does not run. Only `memberListFilter` makes the second.
 */
export type MemberListFilter =
  | { readonly kind: 'member'; readonly sees: (action: ListedAction) => boolean }
  | { readonly kind: 'off-gate'; readonly [offGate]: true };

/**
 * Whether a list built under `filter` may show `action`.
 *
 * @param filter - The list's filter.
 * @param action - The action, at its fixed tier and declared area.
 */
export function listShows(filter: MemberListFilter, action: ListedAction): boolean {
  return filter.kind === 'off-gate' || filter.sees(action);
}

/**
 * The catalog as one caller is shown it: every entry the filter keeps, at its fixed
 * tier and declared area. When it keeps every entry, as it does for every caller on
 * a Mac, the answer is the SAME catalog object, so its `catalogVersion` and every
 * byte stay as they were. When it leaves any out, the kept entries carry their own
 * hash, so a cache keyed on the version (the CLI's) follows each member's own view,
 * and a cursor minted under another view is refused as one minted under a catalog
 * that changed. The API document never asks: it documents the API, not one view.
 *
 * @param catalog - The full serialized catalog.
 * @param filter - The caller's member filter, built for this one read.
 */
export function viewOfCatalog(
  catalog: CapabilityCatalog,
  filter: MemberListFilter
): CapabilityCatalog {
  // The wire carries an area as a bare string; it is the area the capability declared.
  const kept = catalog.capabilities.filter((entry) =>
    listShows(filter, {
      id: entry.id,
      tier: entry.tier,
      area: entry.area as PermissionAreaId | null,
    })
  );
  if (kept.length === catalog.capabilities.length) return catalog;
  return { ...catalog, capabilities: kept, catalogVersion: computeCatalogVersion(kept) };
}

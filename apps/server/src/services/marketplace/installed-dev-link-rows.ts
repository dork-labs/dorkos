/**
 * How a dev link shows in the installed list: a link a person registered to a
 * folder of theirs, listed from what is behind it or, when nothing readable is,
 * from its record alone.
 *
 * @module services/marketplace/installed-dev-link-rows
 */
import type { DevLinkRecord, InstalledDevLink } from '@dorkos/shared/marketplace-schemas';
import type { InstallRootDir } from './lib/install-roots.js';
import type { InstallationRecord } from './installed-scanner.js';

/** Mark a listed installation as the dev link it is. */
export function withDevLink(
  record: InstallationRecord,
  link: DevLinkRecord,
  state: InstalledDevLink['state']
): InstallationRecord {
  return {
    ...record,
    linked: false,
    package: {
      ...record.package,
      devLink: { path: link.target, state, parked: link.parked !== undefined },
    },
  };
}

/** The row for a dev link nothing readable is behind. */
export function rowFromDevLinkRecord(
  link: DevLinkRecord,
  kind: InstallRootDir,
  state: InstalledDevLink['state']
): InstallationRecord {
  return {
    kind,
    metadata: null,
    linked: false,
    package: {
      name: link.name,
      version: 'unknown',
      type: link.type,
      installPath: link.slot,
      devLink: { path: link.target, state, parked: link.parked !== undefined },
    },
  };
}

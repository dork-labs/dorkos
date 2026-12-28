/**
 * What message search runs on (DOR-4978): the index, the rooms domain's own answer to what a caller
 * may search, and the audit read side's reader for an agent's sessions. Always present and
 * read-only: an install whose index is empty answers `[]`, which needs no flag.
 *
 * @module startup/steps/capability-wiring/doors/search-wiring
 */
import type { Db } from '@dorkos/db';
import type { CapabilityDeps } from '../../../../services/core/capabilities/capability-definition.js';
import { readerFor } from '../../../../services/record/audit/audit-capabilities.js';
import { readableSessionIds } from '../../../../services/record/audit/session-visibility.js';
import type { RoomService } from '../../../../services/rooms/index.js';
import { searchAnswerer } from '../../../../services/search/index.js';
import type { SearchDoorDeps } from '../../../../services/search/search-capability.js';

/**
 * The search capability's deps.
 *
 * @param db - The database holding the index.
 * @param rooms - The rooms domain, which says what a viewer may search.
 * @param accounts - The audit accounts, for naming the agent that reads.
 */
export function searchDoorDepsFor(
  db: Db,
  rooms: Pick<RoomService, 'searchScope'>,
  accounts: NonNullable<CapabilityDeps['auditDeps']>['accounts']
): { searchDoorDeps: SearchDoorDeps } {
  return {
    searchDoorDeps: {
      answer: searchAnswerer(db),
      roomScope: (viewer) => rooms.searchScope(viewer),
      readableSessions: (context, ids) => readableSessionIds(readerFor({ accounts }, context), ids),
    },
  };
}

/**
 * Mount `GET /api/search` (`search.list`) in a test as the app mounts it, over the test's own room
 * service and audit accounts (DOR-4978).
 *
 * @module routes/__tests__/search-group
 */
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import type { MountedGroup } from '../../http/__tests__/hono-group-listener.js';
import { readerFor } from '../../services/record/audit/audit-capabilities.js';
import { auditTrail } from '../../services/record/audit/audit-trail.js';
import { readableSessionIds } from '../../services/record/audit/session-visibility.js';
import { getRoomService } from '../../services/rooms/index.js';
import type { SearchAnswerer } from '../../services/search/index.js';
import { searchDomain } from '../../services/search/search-capability.js';

/**
 * The search as one route group.
 *
 * @param answer - Answers a search for the scope the capability resolved.
 */
export function searchGroup(answer: SearchAnswerer): MountedGroup {
  return capabilityGroup(searchDomain, {
    searchDoorDeps: {
      answer,
      roomScope: (viewer) => getRoomService().searchScope(viewer),
      readableSessions: (context, ids) =>
        readableSessionIds(readerFor({ accounts: auditTrail()?.accounts }, context), ids),
    },
  });
}

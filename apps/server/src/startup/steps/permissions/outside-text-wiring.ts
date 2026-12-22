/**
 * Wire the "Outside text" permission (spec `fewer-asks` §7.1): its reads and person-only writes
 * (`outside-text-writes.ts`). Stored only: nothing reads the switch yet. Also hands the rooms layer
 * the same-room reply rule (§8.2.1).
 *
 * @module startup/steps/permissions/outside-text-wiring
 */
import type { MeshCore } from '@dorkos/mesh';
import type { ConfigManager } from '../../../services/core/config-manager.js';
import type { ActivityService } from '../../../services/record/activity/activity-service.js';
import type { RecordAuditInput } from '../../../services/record/audit/audit-trail.js';
import {
  agentPermissionsWriter,
  narrowingContext,
  narrowingReader,
  observedPermissionReader,
  setOutsideTextWrites,
  type ArrivalRecord,
  type PermissionObserver,
  type PersonSetPermissions,
} from '../../../services/core/permissions/index.js';
import type { CapabilityRegistry } from '../../../services/core/capabilities/index.js';
import { ownerMadeRecord } from '../../../services/core/owner-made.js';
import {
  allowOwnRoomReply,
  forgetOwnRoomReply,
  isOwnRoomPost,
  markNotFromRoom,
} from '../../../services/core/turn-power/marks-from.js';
import { setOwnRoomReplyCheck } from '../../../services/rooms/limits/own-room-reply.js';

/** What the Outside text setting reads and writes through. */
export interface OutsideTextWiring {
  config: ConfigManager;
  mesh: () => MeshCore | undefined;
  registry: () => CapabilityRegistry | undefined;
  observer: PermissionObserver;
  arrivals: ArrivalRecord;
  personSet: PersonSetPermissions;
  activity: ActivityService;
  audit: (input: RecordAuditInput) => unknown;
}

/**
 * Set the Outside text readers and writers.
 *
 * @param wiring - The live config, mesh, permission records, Activity and audit writers.
 */
export function wireOutsideText(wiring: OutsideTextWiring): void {
  const agents = () =>
    (wiring.mesh()?.listWithPaths() ?? []).map((a) => ({
      id: a.id,
      name: a.name,
      ...(a.displayName ? { displayName: a.displayName } : {}),
      projectPath: a.projectPath,
    }));
  setOutsideTextWrites({
    readEveryone: () => wiring.config.get('permissions')?.outsideText,
    writeEveryone: (stop) => {
      wiring.config.set('permissions', { ...wiring.config.get('permissions'), outsideText: stop });
    },
    agents,
    personSet: (agentId) => wiring.personSet.get(agentId),
    // A write builds on what every reader acts on, never the raw file: a file an agent loosened
    // must not become the person-set floor.
    readStored: narrowingReader(observedPermissionReader(wiring.observer), {
      arrivals: wiring.arrivals,
      personSet: wiring.personSet,
      agentAt: (agentPath) => agents().find((a) => a.projectPath === agentPath)?.id,
      context: () => narrowingContext(wiring.config, wiring.registry()),
    }),
    writeAgent: agentPermissionsWriter(wiring),
    ownerMade: (agentId) => ownerMadeRecord()?.isOwnerMade(agentId) === true,
    activity: wiring.activity,
    audit: wiring.audit,
  });
  // The same-room reply rule (§8.2.1): a marked turn's reply into the one room whose own words
  // were all it took. The rooms layer asks it here, so it imports no turn-power code.
  setOwnRoomReplyCheck({
    allow: allowOwnRoomReply,
    wouldAllow: (sessionId, agentPath, roomId) =>
      markNotFromRoom(sessionId, roomId, agentPath) === undefined,
    forget: forgetOwnRoomReply,
    isOwnPost: isOwnRoomPost,
  });
}

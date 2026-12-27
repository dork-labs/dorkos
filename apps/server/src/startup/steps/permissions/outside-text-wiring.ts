/**
 * Wire the "Outside text" permission (spec `fewer-asks` §7.1): its reads and person-only writes
 * (`outside-text-writes.ts`), and the switch the mark reads per read (`outside-text-switch.ts`).
 * Also hands the rooms layer the same-room reply rule (§8.2.1), told which reads the switch let
 * through.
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
  outsideTextStopAt,
  setOutsideTextWrites,
  type ArrivalRecord,
  type PermissionObserver,
  type PersonSetPermissions,
} from '../../../services/core/permissions/index.js';
import type { CapabilityRegistry } from '../../../services/core/capabilities/index.js';
import { ownerMadeRecord } from '../../../services/core/owner-made.js';
import { setOutsideTextPort } from '../../../services/core/turn-power/mark-record/outside-text-switch.js';
import {
  setSwitchReadDrafts,
  turnLetOutsideTextThrough,
} from '../../../services/core/turn-power/chat-outside-words.js';
import {
  allowOwnRoomReply,
  isOwnRoomPost,
  setLetThroughReads,
} from '../../../services/core/turn-power/marks-from.js';
import { getRoomService } from '../../../services/rooms/index.js';
import { runsSwitchReadDraft } from '../../../services/rooms/handoff/seat-stand-in.js';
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
 * Set the Outside text readers and writers, and the switch the mark reads.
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
    // A write builds on what every reader acts on, never the raw file.
    readStored: narrowingReader(observedPermissionReader(wiring.observer), {
      arrivals: wiring.arrivals,
      personSet: wiring.personSet,
      agentAt: (agentPath) => agents().find((a) => a.projectPath === agentPath)?.id,
      context: () => narrowingContext(wiring.config, wiring.registry()),
    }),
    writeAgent: agentPermissionsWriter(wiring),
    saveChoice: (agentId, write) => wiring.personSet.apply(agentId, write),
    ownerMade: (agentId) => ownerMadeRecord()?.isOwnerMade(agentId) === true,
    activity: wiring.activity,
    audit: wiring.audit,
  });
  setOutsideTextPort({ stopAt: outsideTextStopAt });
  // A read the switch let through, in this chat or any of its agent's, leaves the room's words
  // the only source on record: it counts as another source in the same-room rule (fewer asks D9).
  setLetThroughReads(turnLetOutsideTextThrough);
  // A room chat running a draft handed off from a chat the switch let a read through counts as
  // having such a read, from the fact stored with the hand-off. Before the rooms start, none does.
  setSwitchReadDrafts((sessionId) => {
    const handoffs = roomHandoffs();
    if (handoffs === undefined) return false;
    return runsSwitchReadDraft(handoffs.running.values(), sessionId, (s) => handoffs.isSeat(...s));
  });
  // The same-room reply rule (§8.2.1): a marked turn's reply into the one room whose own words
  // were all it took. The rooms layer asks it here, so it imports no turn-power code.
  setOwnRoomReplyCheck({ allow: allowOwnRoomReply, isOwnPost: isOwnRoomPost });
}

/** The running server's hand-offs, or `undefined` before the rooms start. */
function roomHandoffs(): ReturnType<typeof getRoomService>['handoffs'] | undefined {
  try {
    return getRoomService().handoffs;
  } catch {
    return undefined;
  }
}

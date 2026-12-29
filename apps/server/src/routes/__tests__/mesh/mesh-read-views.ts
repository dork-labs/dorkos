/**
 * The mesh routes' own read views, as boot hands them to the registry's doors
 * (`startup/steps/capabilities.ts`), for tests that serve those doors.
 */
import type { MeshReadViews } from '../../../services/mesh/doors/mesh-capability-deps.js';
import {
  projectComputerPlacement,
  projectComputerPlacementById,
} from '../../computer-placement.js';
import { enrichTopology } from '../../mesh-topology.js';
import { agentUpdatePort } from '../../mesh-agent-patch-http.js';
import { seedHeartbeatFile } from '../../../services/heartbeats/heartbeat-file.js';

/** What the doors shape their answers with. */
export const meshReadViews: MeshReadViews = {
  enrichTopology,
  projectPlacement: projectComputerPlacement,
  projectPlacementById: projectComputerPlacementById,
};

/** What boot hands the doors beside the registry: the read views, the heartbeat seed and the
 * update's checks and write. */
export const meshDoorPorts = {
  views: meshReadViews,
  seedHeartbeatFile,
  agentUpdate: agentUpdatePort,
};

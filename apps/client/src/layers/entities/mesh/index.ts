/**
 * Mesh entity — domain hooks for mesh agent discovery and registry.
 *
 * @module entities/mesh
 */
export { useMeshEnabled } from './model/use-mesh-config';
export { useMeshAgentPaths } from './model/use-mesh-agent-paths';
export {
  useBuddyAgents,
  useBuddyNickname,
  useBuddyNicknameAtPath,
  useBuddyRoomFaces,
} from './model/use-buddy-agents';
export { useMeshMemberId, useMeshMemberIds } from './model/use-mesh-member-ids';
export { useRegisteredAgents } from './model/use-mesh-agents';
export { useRegisterAgent } from './model/use-mesh-register';
export { useDenyAgent } from './model/use-mesh-deny';
export { useUnregisterAgent } from './model/use-mesh-unregister';
export { useDeleteAgentData } from './model/use-delete-agent-data';
export { useClearDenial } from './model/use-clear-denial';
export {
  useAgentPauses,
  useAgentPause,
  usePauseAgent,
  useResumeAgent,
  AGENT_PAUSES_KEY,
} from './model/use-agent-pauses';
export { useUpdateAgent } from './model/use-mesh-update';
export { useDeniedAgents } from './model/use-mesh-denied';
export { useMeshStatus, MESH_STATUS_KEY } from './model/use-mesh-status';
export { useMeshAgentHealth } from './model/use-mesh-agent-health';
export { useMeshHeartbeat } from './model/use-mesh-heartbeat';
export { useTopology } from './model/use-mesh-topology';
export { useUpdateAccessRule, useAgentAccess, useSetOpenMesh } from './model/use-mesh-access';
export {
  OpenMeshSwitch,
  OpenMeshNotice,
  OpenMeshSwitchRow,
  OpenMeshNoticeRow,
  OPEN_MESH_LABEL,
} from './ui/OpenMeshSwitch';
export type { OpenMeshRowProps } from './ui/OpenMeshSwitch';
export {
  useAgentSendPolicy,
  useSendPolicyPrograms,
  useSetAgentSendPolicy,
} from './model/use-agent-send-policy';
export { AgentPausedNotice } from './ui/AgentPausedNotice';
export type { AgentPausedNoticeProps } from './ui/AgentPausedNotice';
export { useMeshScanRoots } from './model/use-mesh-scan-roots';
export { useAgentsSync, AGENT_IDENTITY_CACHES } from './model/use-agents-sync';

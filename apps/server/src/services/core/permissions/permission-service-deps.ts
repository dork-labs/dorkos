/**
 * What the permission service reads and writes through, kept apart from the
 * service so its file stays under the line ratchet.
 *
 * @module services/core/permissions/permission-service-deps
 */
import type { PermissionStop } from '@dorkos/shared/agent-runtime';
import type { ActionConsent, CapabilitySource, CapabilityTier } from '@dorkos/shared/capabilities';
import type {
  AgentPermissions,
  PermissionAreaId,
  PermissionChange,
  PermissionConfigInput,
} from '@dorkos/shared/permissions';
import type { ActivityService } from '../../record/activity/activity-service.js';
import type { PermissionAgentRef } from './permission-service.js';
import type { AppRowSources } from './app-rows/app-row-entries.js';
import type { LevelReach } from './level-reach-note.js';
import type { PersonSetWrite } from './person-set/person-set-write.js';

/** One action as the permission pages list it. */
export interface PermissionActionInfo {
  /** Capability id or hand-registered tool name. */
  id: string;
  /** The title a person reads. */
  title: string;
  /** The action's tier. */
  tier: CapabilityTier;
  /** Its area, or `null` for an action with no switch. */
  area: PermissionAreaId | null;
  /** The MCP tool name the action is listed under, when it has one. */
  toolName?: string;
  /** It asks unless a person set this exact action to Allowed (DOR-2328). */
  alwaysAsks?: true;
  /** It asks whatever is saved, so it takes Block and Ask only (`permissionActions`). */
  neverAllowed?: true;
  /** A read that some calls turn into an action that asks (`escalate`). */
  readMayAsk?: true;
  /** It runs someone else's code, so an area-level Allowed still asks. */
  consent?: ActionConsent;
  /** A connected-app row, listed apart from the area's actions (`app-rows/app-row-entries.ts`). */
  appRow?: true;
  /** The running extension it came from; absent on DorkOS's own actions (DOR-2685). */
  source?: CapabilitySource;
}

/** The stored Files & commands stops: the global one, and each runtime's own. */
export interface StoredTrustStops {
  /** `runtimes.defaultTrustStop`. */
  global: PermissionStop | null;
  /** Each runtime's own stop, by runtime id (`claude-code`, `codex`, `opencode`). */
  perRuntime: Readonly<Record<string, PermissionStop | null>>;
}

/** Everything the service reads and writes through. */
export interface PermissionServiceDeps {
  /** The install's `permissions` config section, read and written whole. */
  config: {
    get: () => PermissionConfigInput & { upgradeSweptVersion: string | null };
    set: (next: PermissionConfigInput & { upgradeSweptVersion: string | null }) => void;
    /** The stored Files & commands stops. */
    trustStops: () => StoredTrustStops;
    /** Write the global Files & commands stop (`null` = not set). */
    setGlobalTrustStop: (stop: PermissionStop | null) => void;
    /**
     * Write one runtime's own Files & commands stop (`null` = not set). Returns
     * false for a runtime this build does not know, which writes nothing.
     */
    setRuntimeTrustStop: (runtime: string, stop: PermissionStop | null) => boolean;
  };
  /** The registered agents and the manifest write-through. */
  agents: {
    list: () => PermissionAgentRef[];
    /** Read an agent's stored overrides fresh off its manifest file. */
    readPermissions: (projectPath: string) => Promise<AgentPermissions | undefined>;
    /**
     * Write an agent's overrides through the manifest (absent = inherit all),
     * and what the write chose to the person-set record. `next` may hold values
     * nobody chose, so `write` says which keys a person did.
     */
    writePermissions: (
      agentId: string,
      next: AgentPermissions | undefined,
      write: PersonSetWrite
    ) => Promise<void>;
    /** Record what a write chose when it leaves the agent's file as it is. */
    saveChoice: (agentId: string, write: PersonSetWrite) => void;
    /**
     * The agent's settings exactly as its file holds them, for the arrival
     * screen, which must see what it is narrowing. Defaults to
     * {@link readPermissions}.
     */
    readStoredPermissions?: (projectPath: string) => Promise<AgentPermissions | undefined>;
  };
  /** Every action an agent can reach, with its area. Read per call. */
  actions: () => PermissionActionInfo[];
  /** What the connected-app rows read; absent, there are none. */
  apps?: AppRowSources;
  /** Whether the record of screened arrivals can be read and saved. */
  arrivalsHealthy?: () => boolean;
  /** The Activity log, absent in a process with none. */
  activity?: Pick<ActivityService, 'emit' | 'list' | 'get'>;
  /**
   * What a change to a level adds to its history line: how many existing chats
   * it reaches, and which rose (DOR-3175). Absent, or `undefined` for a change
   * that moves no chat, and the line is as it was.
   */
  levelReach?: (changes: readonly PermissionChange[]) => Promise<LevelReach | undefined>;
}

/**
 * The agent permission model on the server (spec `agent-permissions`): the one
 * write owner, the audit history, and the boot-time upgrade sweep.
 *
 * @module services/core/permissions
 */
import { isAlwaysAskingExtensionTool } from '../capabilities/extension-contribution.js';
import type { MeshCore } from '@dorkos/mesh';
import type { AgentPermissions } from '@dorkos/shared/permissions';

import { agentModeListedActions } from '../../tasks/agent-mode/agent-mode-actions.js';
import type { CapabilityRegistry } from '../capabilities/index.js';
import type { ConfigManager } from '../config-manager.js';
import type { ActivityService } from '../../record/activity/activity-service.js';
import type { PermissionObserver } from './permission-observer.js';
import type { ArrivalRecord } from './arrival-record.js';
import {
  gateViewOf,
  neverTakesAllow,
  readAgentPermissionsFromManifest,
} from '../capabilities/permission-enforcement.js';
import {
  narrowArrivedPermissions,
  stricterPermissions,
  type NarrowingContext,
} from './arrival-narrowing.js';
import type { PersonSetPermissions } from './person-set-permissions.js';
import type { PermissionServiceDeps } from './permission-service-deps.js';
import { seedPersonSetPermissions } from './person-set-seed.js';
import { PERMISSION_CHANGED_EVENT, isFloorArea } from '@dorkos/shared/permissions';
import type { PermissionStop } from '@dorkos/shared/agent-runtime';

import {
  PermissionService,
  type PermissionActionInfo,
  type PermissionAgentRef,
  type StoredTrustStops,
} from './permission-service.js';

export {
  PermissionError,
  PermissionService,
  type PermissionActionInfo,
  type PermissionAgentRef,
} from './permission-service.js';
export type { PermissionErrorCode } from './permission-values.js';
export {
  readRawManifestFile,
  runPermissionRetirements,
  runPermissionUpgradeSweep,
} from './permission-upgrade-sweep.js';
export {
  captureLiveStandingGrants,
  readStandingGrantLicence,
  recordEndedStandingGrants,
  ENDED_STANDING_GRANTS_FILE,
  type StandingGrantLicence,
} from './ended-standing-grants.js';
export { PermissionObserver } from './permission-observer.js';
export { createAlwaysSuggestion } from './always-suggestion.js';
export { ArrivalRecord } from './arrival-record.js';
export { PersonSetPermissions } from './person-set-permissions.js';
export {
  askForOldDefaultAllows,
  oldAllowChanges,
  type OldAllowsAsked,
} from './person-set/old-allows.js';
export { OwnerMadeRecord } from './owner-made-record.js';
export {
  answerOwnerMadeMoved,
  answerOwnerMadePrompt,
  ownerMadeMovedReason,
  setOwnerMade,
  setOwnerMadeWrites,
} from './owner-made-writes.js';
export {
  outsideTextStopAt,
  readAgentOutsideText,
  readOutsideTextOverview,
  setAgentOutsideText,
  setEveryoneOutsideText,
  setOutsideTextWrites,
} from './outside-text-writes.js';
export {
  addTrustedSource,
  configTrustedSourceStore,
  listTrustedSources,
  removeTrustedSource,
  setTrustedSourceWrites,
} from './trusted-source-writes.js';
export { narrowArrivedPermissions, type NarrowingContext } from './arrival-narrowing.js';
export { readAgentPermissionsFromManifest } from '../capabilities/permission-enforcement.js';
export {
  personWriter,
  agentRequestWriter,
  recordPermissionChange,
  type PermissionWriter,
} from './permission-history.js';
/**
 * The permission history read, for the permissions tests.
 *
 * @internal Exported for testing.
 */
export { listPermissionHistory } from './permission-history.js';

/**
 * Every action an agent can reach, with its area: the registry's capabilities
 * (every DorkOS tool is one since C9b), plus the scheduled-task experiment's two.
 *
 * @param registry - The composed registry, or `undefined` before it exists.
 */
export function permissionActions(
  registry: CapabilityRegistry | undefined
): PermissionActionInfo[] {
  // Listed by the id the gate decides it as: a moved tool keeps its old name (C9a).
  const asksByDefault = (cap: CapabilityRegistry['capabilities'][number]): boolean =>
    !!cap.describeApprovalChange || !!cap.asksByDefault || isAlwaysAskingExtensionTool(cap);
  const capabilities: PermissionActionInfo[] = (registry?.capabilities ?? []).map((cap) => ({
    id: gateViewOf(cap).id,
    title: cap.title,
    tier: cap.tier,
    area: cap.area,
    ...(cap.consent ? { consent: cap.consent } : {}),
    ...(cap.surfaces.mcp ? { toolName: cap.surfaces.mcp.toolName } : {}),
    ...(asksByDefault(cap) ? { alwaysAsks: true as const } : {}),
    ...(neverTakesAllow(cap) && (asksByDefault(cap) || (cap.area !== null && isFloorArea(cap.area)))
      ? { neverAllowed: true as const }
      : {}),
    ...(cap.tier === 'observe' && cap.escalate ? { readMayAsk: true as const } : {}),
    ...(cap.source ? { source: cap.source } : {}),
  }));
  // A scheduled task's mode and its approval, while that experiment is on (DOR-3703).
  return [...capabilities, ...agentModeListedActions()];
}

/** The live services the production permission service is built over. */
export interface PermissionServiceWiring {
  /** User config. */
  config: ConfigManager;
  /** The agent registry and manifest write-through, absent when Mesh is off. */
  mesh: () => MeshCore | undefined;
  /** The capability registry, composed after the routes are mounted. */
  registry: () => CapabilityRegistry | undefined;
  /** The Activity writer. */
  activity: ActivityService;
  /** Notices changes made to an agent's settings file outside DorkOS. */
  observer: PermissionObserver;
  /** The agents whose folder's settings have not been screened yet. */
  arrivals: ArrivalRecord;
  /** What a person set for each agent, the floor under its own file. */
  personSet: PersonSetPermissions;
  /** What the connected-app rows read; absent, there are none. */
  apps?: PermissionServiceDeps['apps'];
  /** How many existing chats a change to agents' levels reaches (DOR-3175). */
  levelReach?: PermissionServiceDeps['levelReach'];
}

/**
 * Every registered agent as the boot-time permission sweeps name it: id, name,
 * display name and folder.
 *
 * @param mesh - The agent registry.
 */
export function permissionAgentRefs(mesh: Pick<MeshCore, 'listWithPaths'>): PermissionAgentRef[] {
  return mesh.listWithPaths().map((a) => ({
    id: a.id,
    name: a.name,
    ...(a.displayName ? { displayName: a.displayName } : {}),
    projectPath: a.projectPath,
  }));
}

/**
 * Read an agent's settings fresh off its manifest, and let the observer compare
 * them with the last value DorkOS saw, so an edit made outside DorkOS is
 * recorded the first time anything reads it. The gate, the tool lists and the
 * permission pages all read through this.
 *
 * @param observer - The observer to report each read to.
 */
export function observedPermissionReader(
  observer: PermissionObserver
): (agentPath: string) => Promise<AgentPermissions | undefined> {
  return (agentPath) => observer.readObserved(agentPath);
}

/** Where each runtime keeps its own Files & commands stop in config. */
const RUNTIME_TRUST_STOP_PATHS: Readonly<Record<string, string>> = {
  'claude-code': 'runtimes.claudeCode.defaultTrustStop',
  codex: 'runtimes.codex.defaultTrustStop',
  opencode: 'runtimes.opencode.defaultTrustStop',
};

/**
 * The stored Files & commands stops, read fresh.
 *
 * @param config - The config manager.
 */
export function readTrustStops(config: Pick<ConfigManager, 'getDot'>): StoredTrustStops {
  const read = (path: string) => (config.getDot(path) as PermissionStop | null | undefined) ?? null;
  return {
    global: read('runtimes.defaultTrustStop'),
    perRuntime: Object.fromEntries(
      Object.entries(RUNTIME_TRUST_STOP_PATHS).map(([runtime, path]) => [runtime, read(path)])
    ),
  };
}

/**
 * The defaults an arriving agent's settings are narrowed against, read fresh.
 *
 * @param config - The config manager.
 * @param registry - The capability registry, for the action catalog.
 */
export function narrowingContext(
  config: Pick<ConfigManager, 'get' | 'getDot'>,
  registry: CapabilityRegistry | undefined
): NarrowingContext {
  return {
    config: config.get('permissions'),
    actions: new Map(permissionActions(registry).map((a) => [a.id, a])),
    globalStop: readTrustStops(config).global,
    runtimeStops: Object.values(readTrustStops(config).perRuntime).filter(
      (stop): stop is PermissionStop => stop !== null
    ),
  };
}

/**
 * A settings reader that narrows an agent still pending in the arrival record
 * (spec `agent-permissions`, review D1): until DorkOS has screened an arriving
 * agent's folder into its file, its own settings count only where they are
 * strictly stricter than the defaults. Every reader the gate, the tool lists
 * and the permission pages use goes through this, so none of them can honour
 * a folder's settings as written.
 *
 * Pending or screened, an agent's file is then held to what a person set
 * (DOR-3107): key by key, the stricter of the file and the person-set record
 * wins, so an agent that edits its own file can tighten itself and never
 * loosen itself.
 *
 * @param read - The underlying reader.
 * @param deps - The arrival record, the person-set record, the path-to-agent
 *   lookup and the defaults.
 */
export function narrowingReader(
  read: (agentPath: string) => Promise<AgentPermissions | undefined>,
  deps: {
    arrivals: ArrivalRecord;
    personSet: Pick<PersonSetPermissions, 'get'>;
    agentAt: (agentPath: string) => string | undefined;
    context: () => NarrowingContext;
  }
): (agentPath: string) => Promise<AgentPermissions | undefined> {
  return async (agentPath) => {
    const agentId = deps.agentAt(agentPath);
    // A folder that is not a registered agent has no settings of its own: its
    // file was never screened, so it follows the defaults.
    if (!agentId) return undefined;
    const stored = await read(agentPath);
    const context = deps.context();
    // A pending agent keeps only what is stricter than the defaults, and still
    // answers to what a person set: an agent held by a fold that could not
    // finish has a floor (DOR-5604), a real arrival has none yet.
    const own = deps.arrivals.isPending(agentId)
      ? narrowArrivedPermissions(stored, context).kept
      : stored;
    return stricterPermissions(own, deps.personSet.get(agentId), context);
  };
}

/**
 * The first thing every arrival does (review D1): mark the agent pending, so
 * every reader narrows its folder's settings from this moment, then screen
 * them into its file and clear the mark only once that write has landed. A
 * write that cannot land leaves the agent pending, narrowed, for good or until
 * a later boot's retry succeeds.
 *
 * @param deps - The arrival record, the screen, and where to report.
 * @returns The step, for the agent-created seam.
 */
export function createArrivalStep(deps: {
  arrivals: ArrivalRecord;
  screen: () => ((agentId: string) => Promise<{ written: boolean }>) | undefined;
  logger: { warn: (...args: unknown[]) => void };
}): (agentId: string) => Promise<void> {
  return async (agentId) => {
    // Synchronous, before anything awaits.
    deps.arrivals.markPending(agentId);
    try {
      const screened = await deps.screen()?.(agentId);
      if (screened?.written) deps.arrivals.clear(agentId);
    } catch (err) {
      deps.logger.warn("[Permissions] could not write an arriving agent's screened settings", {
        agentId,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  };
}

/**
 * What every record does when an agent leaves. A later folder reusing its id is
 * screened as the newcomer it is, and is not owner-made. What a person set for
 * the agent only stays or gets stricter (`keepStricterChoices`), so a folder
 * that was only missing for a while comes back no looser than it left.
 *
 * @param deps - The records.
 * @returns The step, for Mesh's unregister callback.
 */
export function createDepartureStep(deps: {
  arrivals: Pick<ArrivalRecord, 'clear'>;
  observer: Pick<PermissionObserver, 'forget'>;
  personSet: Pick<PersonSetPermissions, 'apply'>;
  ownerMade: () => { forget: (agentId: string) => void } | undefined;
}): (agentId: string) => void {
  return (agentId) => {
    deps.arrivals.clear(agentId);
    void deps.observer.forget(agentId);
    deps.ownerMade()?.forget(agentId);
    deps.personSet.apply(agentId, { kind: 'keep-stricter' });
  };
}

/**
 * The fields of the `permissions` section the permission service writes: everything but the
 * folder allow records (DOR-3039) and the trusted sources (spec `fewer-asks` §7.2), which have
 * writers of their own. The service builds its `next` from a read taken before an await, so
 * carrying either would put back a yes, or a trusted source, a person's newer change had replaced.
 *
 * @param next - The section as the service built it.
 * @internal Exported for testing.
 */
export function serviceOwnedPermissionFields<T extends object>(next: T): Partial<T> {
  const {
    approvedFolderAllows: _approved,
    refusedFolderAllows: _refused,
    approvedFolderAllowRules: _rules,
    trustedSources: _trusted,
    ...owned
  } = next as T & Record<string, unknown>;
  return owned as Partial<T>;
}

/**
 * The one way DorkOS writes an agent's settings: its manifest, through the observer so the write
 * is not mistaken for an outside edit, then the keys it chose in the person-set record. Shared by
 * the permission service and the Outside text writes (spec `fewer-asks` §7.1).
 *
 * @param wiring - The mesh, the observer and the person-set record.
 */
export function agentPermissionsWriter(
  wiring: Pick<PermissionServiceWiring, 'mesh' | 'observer' | 'personSet'>
): PermissionServiceDeps['agents']['writePermissions'] {
  return async (agentId, next, chosen) => {
    const mesh = wiring.mesh();
    if (!mesh) throw new Error('The agent registry is not running, so no agent can be changed.');
    const agentPath = mesh.listWithPaths().find((a) => a.id === agentId)?.projectPath;
    const write = async () => {
      await mesh.update(agentId, { permissions: next });
    };
    if (agentPath) await wiring.observer.writing(agentPath, next, write);
    else await write();
    // The keys a write chose are a person's, or an agent's own change its
    // Permissions area let it make: either way they are the new floor
    // (DOR-3107). The rest of `next` was only carried along, so it is not.
    wiring.personSet.apply(agentId, chosen);
  };
}

/**
 * Build the production permission service.
 *
 * @param wiring - The live config, mesh, registry and activity handles.
 */
export function createPermissionService(wiring: PermissionServiceWiring): PermissionService {
  return new PermissionService({
    config: {
      get: () => wiring.config.get('permissions'),
      // Merged onto the stored section, so a field the service does not know
      // (`trustedStoresAppliedAt`) is never dropped by its write. The folder
      // allow records are never the service's to write: its `next` is built
      // from a read taken before an await, so carrying them would put back a
      // yes a person's newer answer had just replaced (DOR-3039).
      set: (next) => {
        wiring.config.set('permissions', {
          ...wiring.config.get('permissions'),
          ...serviceOwnedPermissionFields(next),
        });
      },
      trustStops: () => readTrustStops(wiring.config),
      setGlobalTrustStop: (stop) => {
        wiring.config.setDot('runtimes.defaultTrustStop', stop);
      },
      setRuntimeTrustStop: (runtime, stop) => {
        const path = RUNTIME_TRUST_STOP_PATHS[runtime];
        if (!path) return false;
        wiring.config.setDot(path, stop);
        return true;
      },
    },
    agents: {
      list: (): PermissionAgentRef[] => {
        const mesh = wiring.mesh();
        if (!mesh) return [];
        return mesh.listWithPaths().map((a) => ({
          id: a.id,
          name: a.name,
          ...(a.displayName ? { displayName: a.displayName } : {}),
          projectPath: a.projectPath,
          // The roster entry carries no runtime; the registry row does.
          ...(mesh.get(a.id)?.runtime ? { runtime: mesh.get(a.id)!.runtime } : {}),
        }));
      },
      readPermissions: narrowingReader(observedPermissionReader(wiring.observer), {
        arrivals: wiring.arrivals,
        personSet: wiring.personSet,
        agentAt: (agentPath) =>
          wiring
            .mesh()
            ?.listWithPaths()
            .find((a) => a.projectPath === agentPath)?.id,
        context: () => narrowingContext(wiring.config, wiring.registry()),
      }),
      writePermissions: agentPermissionsWriter(wiring),
      saveChoice: (agentId, write) => wiring.personSet.apply(agentId, write),
      readStoredPermissions: readAgentPermissionsFromManifest,
    },
    actions: () => permissionActions(wiring.registry()),
    ...(wiring.apps ? { apps: wiring.apps } : {}),
    arrivalsHealthy: () => wiring.arrivals.isHealthy(),
    activity: wiring.activity,
    ...(wiring.levelReach ? { levelReach: wiring.levelReach } : {}),
  });
}

/**
 * Seed the person-set record on the first boot that has it (DOR-3107), from
 * each agent's raw settings file and the whole permission history.
 *
 * @param deps - The record, the agent registry, the history and the defaults.
 */
export async function seedPersonSetOnBoot(deps: {
  personSet: PersonSetPermissions;
  mesh: () => Pick<MeshCore, 'listWithPaths'> | undefined;
  activity: Pick<ActivityService, 'listByEventTypes'>;
  config: Pick<ConfigManager, 'get' | 'getDot'>;
  registry: () => CapabilityRegistry | undefined;
}): Promise<void> {
  // No registry, no seed: seeding an empty list would hold every agent at the
  // defaults for good. Unseeded is the same fail-closed answer, retried next boot.
  const mesh = deps.mesh();
  if (!mesh) return;
  await seedPersonSetPermissions({
    personSet: deps.personSet,
    agents: () => mesh.listWithPaths(),
    readFile: readAgentPermissionsFromManifest,
    history: () =>
      deps.activity.listByEventTypes([PERMISSION_CHANGED_EVENT], '1970-01-01T00:00:00.000Z'),
    context: () => narrowingContext(deps.config, deps.registry()),
  });
}

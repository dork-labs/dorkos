/**
 * An in-memory permission world for the permission service and route tests: a
 * config section, a handful of agents with manifest-backed overrides, and an
 * Activity log that records what was emitted. Every piece is a real value the
 * service reads and writes, so a test asserts on the state it left behind.
 */
import type { PermissionServiceDeps } from '../permission-service-deps.js';
import type {
  AgentPermissions,
  PermissionConfigInput,
  PermissionState,
} from '@dorkos/shared/permissions';
import type { ActivityItem, ListActivityQuery } from '@dorkos/shared/activity-schemas';

import type { PermissionStop } from '@dorkos/shared/agent-runtime';

import { PermissionService, type PermissionActionInfo } from '../permission-service.js';
import { stricterPermissions, type NarrowingContext } from '../arrival-narrowing.js';
import type { PersonSetPermissions } from '../person-set-permissions.js';

/** The actions the fixture world knows. */
const FIXTURE_ACTIONS: PermissionActionInfo[] = [
  { id: 'rooms.create', title: 'Open a room', tier: 'act', area: 'rooms' },
  { id: 'rooms.merge', title: 'Merge into main', tier: 'act', area: 'rooms' },
  { id: 'rooms.post', title: 'Post in a room', tier: 'act', area: null },
  { id: 'operator.config_patch', title: 'Change settings', tier: 'act', area: null },
  { id: 'permissions.change', title: 'Change a permission', tier: 'act', area: 'permissions' },
  {
    id: 'operator.update_agent_boundaries',
    title: "Change an agent's safety boundaries",
    tier: 'destructive',
    area: 'safety',
  },
  {
    id: 'operator.update_agent_execution',
    title: 'Change what an agent runs on',
    tier: 'destructive',
    area: 'agents',
    alwaysAsks: true,
  },
];

/** One agent in the fixture world. */
export interface FixtureAgent {
  id: string;
  name: string;
  displayName?: string;
  projectPath: string;
  runtime?: string;
  permissions?: AgentPermissions;
}

/** A fresh fixture world. */
export function createPermissionWorld(
  options: {
    preset?: PermissionConfigInput['preset'];
    defaults?: PermissionConfigInput['defaults'];
    agents?: FixtureAgent[];
    /** The global Files & commands stop; `act` (Balanced's) by default. */
    trustStop?: PermissionStop | null;
    /** Per-runtime stops, by runtime id. */
    runtimeStops?: Record<string, PermissionStop | null>;
    /** Make every agent write throw, as a read-only settings file would. */
    writeFails?: boolean;
    /** Whether the record of screened arrivals can be read. */
    arrivalsHealthy?: boolean;
    /** Extra actions beside the fixture ones, e.g. a running extension's tools. */
    extraActions?: PermissionActionInfo[];
    /** The note a change to agents' levels carries (DOR-3175). */
    levelReach?: PermissionServiceDeps['levelReach'];
    /** The connected accounts, for the app rows. */
    apps?: PermissionServiceDeps['apps'];
    /**
     * A real person-set record under the agents' files, over this world's own
     * defaults. Without one, an agent's file is all there is to read.
     */
    personSet?: (defaults: () => NarrowingContext) => PersonSetPermissions;
  } = {}
) {
  const config = {
    preset: options.preset ?? null,
    defaults: options.defaults ?? { areas: {}, actions: {} },
    upgradeSweptVersion: null as string | null,
  };
  const agents = new Map<string, FixtureAgent>(
    (options.agents ?? []).map((a) => [a.id, structuredClone(a)])
  );
  const events: ActivityItem[] = [];
  /** The stored Files & commands stops. Balanced's stop by default. */
  const stops: {
    global: PermissionStop | null;
    perRuntime: Record<string, PermissionStop | null>;
  } = {
    global: options.trustStop === undefined ? 'act' : options.trustStop,
    perRuntime: { ...(options.runtimeStops ?? {}) },
  };
  let clock = Date.parse('2026-09-01T00:00:00.000Z');

  const activity = {
    emit: async (
      event: Omit<ActivityItem, 'id' | 'occurredAt'> & { id?: string; occurredAt?: string }
    ) => {
      clock += 1000;
      events.push({
        id: event.id ?? `evt-${events.length + 1}`,
        occurredAt: event.occurredAt ?? new Date(clock).toISOString(),
        actorType: event.actorType,
        actorId: event.actorId ?? null,
        actorLabel: event.actorLabel,
        category: event.category,
        eventType: event.eventType,
        resourceType: event.resourceType ?? null,
        resourceId: event.resourceId ?? null,
        resourceLabel: event.resourceLabel ?? null,
        summary: event.summary,
        linkPath: event.linkPath ?? null,
        metadata: event.metadata ?? null,
      });
    },
    get: async (id: string) => events.find((e) => e.id === id),
    list: async (query: ListActivityQuery, after?: { at: string; id: string }) => {
      const cats = query.categories?.split(',');
      const rows = [...events]
        .reverse()
        .filter((e) => !cats || cats.includes(e.category))
        .filter((e) => !query.before || e.occurredAt < query.before)
        .filter(
          (e) => !after || e.occurredAt < after.at || (e.occurredAt === after.at && e.id < after.id)
        );
      const page = rows.slice(0, query.limit);
      return {
        items: page,
        nextCursor: rows.length > query.limit ? page.at(-1)!.occurredAt : null,
      };
    },
  };

  const actions = [...FIXTURE_ACTIONS, ...(options.extraActions ?? [])];
  const context = (): NarrowingContext => ({
    config,
    actions: new Map(actions.map((a) => [a.id, a])),
    globalStop: stops.global,
    runtimeStops: Object.values(stops.perRuntime).filter((s) => s !== null),
  });
  const personSet = options.personSet?.(context);
  const readFile = (projectPath: string): AgentPermissions | undefined =>
    structuredClone([...agents.values()].find((a) => a.projectPath === projectPath)?.permissions);

  const service = new PermissionService({
    config: {
      get: () => structuredClone(config),
      set: (next) => Object.assign(config, structuredClone(next)),
      trustStops: () => structuredClone(stops),
      setGlobalTrustStop: (stop) => {
        stops.global = stop;
      },
      setRuntimeTrustStop: (runtime, stop) => {
        if (!['claude-code', 'codex', 'opencode'].includes(runtime)) return false;
        stops.perRuntime[runtime] = stop;
        return true;
      },
    },
    agents: {
      list: () =>
        [...agents.values()].map((a) => ({
          id: a.id,
          name: a.name,
          ...(a.displayName ? { displayName: a.displayName } : {}),
          projectPath: a.projectPath,
          ...(a.runtime ? { runtime: a.runtime } : {}),
        })),
      readPermissions: async (projectPath) => {
        const file = readFile(projectPath);
        if (!personSet) return file;
        const id = [...agents.values()].find((a) => a.projectPath === projectPath)!.id;
        return stricterPermissions(file, personSet.get(id), context());
      },
      readStoredPermissions: async (projectPath) => readFile(projectPath),
      writePermissions: async (agentId, next, write) => {
        if (options.writeFails) throw new Error('EACCES: permission denied');
        const agent = agents.get(agentId)!;
        if (next) agent.permissions = structuredClone(next);
        else delete agent.permissions;
        personSet?.apply(agentId, write);
      },
      saveChoice: (agentId, write) => personSet?.apply(agentId, write),
    },
    actions: () => actions,
    arrivalsHealthy: () => options.arrivalsHealthy ?? true,
    activity,
    ...(options.apps ? { apps: options.apps } : {}),
    ...(options.levelReach ? { levelReach: options.levelReach } : {}),
  });

  return {
    service,
    config,
    stops,
    agents,
    events,
    activity,
    /** One agent's stored area state, or undefined. */
    agentArea: (id: string, area: string): PermissionState | undefined =>
      agents.get(id)?.permissions?.areas?.[area],
  };
}

/** Two agents, one of them set differently for Rooms. */
export const TWO_AGENTS: FixtureAgent[] = [
  {
    id: 'agent-auditor',
    name: 'security-auditor',
    projectPath: '/agents/security-auditor',
    permissions: { areas: { rooms: 'blocked' } },
  },
  { id: 'agent-test', name: 'test-bot', displayName: 'Test Bot', projectPath: '/agents/test-bot' },
];

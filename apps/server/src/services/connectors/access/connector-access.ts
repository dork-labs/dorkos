/**
 * Who can use a connected app: the three services that keep it, built
 * together because each leans on the one before (moved out of `index.ts`).
 *
 * - {@link ConnectorReconciliationService} reads an app's actions and records
 *   who may use which, for a named agent or every agent.
 * - {@link LevelFollower} keeps every level ("Read", "Read and write") following
 *   its app's actions (ADR 260929-071355): each leveled app is read at least
 *   every 12 hours while the server runs, and right after an update, which may
 *   classify actions differently.
 * - {@link TrustedConnectionSharing} shares a connected app with every agent on
 *   a Trusted install (spec `trusted-by-default-flip` §5.6).
 * - {@link ConnectorGrantExclusionService} leaves one agent out of that share
 *   (DOR-3961).
 * - {@link ConnectorAgentAllowanceService} keeps a person's yes for one agent to
 *   change things in one app without asking (DOR-5645).
 *
 * @module services/connectors/access/connector-access
 */
import path from 'node:path';
import { logger } from '../../../lib/logger.js';
import { SERVER_VERSION } from '../../../lib/version.js';
import type { ConfigManager } from '../../core/config-manager.js';
import {
  ConnectorReconciliationService,
  type ConnectorReconciliationServiceOptions,
} from '../reconciliation-service.js';
import { LevelFollower } from '../resources/level-follower.js';
import type { EveryAgentChangeWriter } from '../every-agent-activity.js';
import { ConnectorAgentAllowanceService } from './agent-allowances.js';
import { setLiveAllowanceReader } from './allowance-preflight.js';
import { ConnectorGrantExclusionService } from './grant-exclusions.js';
import { upgradeComposioWriteLevels } from './composio-write-upgrade.js';
import { TrustedConnectionSharing } from './trusted-sharing.js';

/** What {@link createConnectorAccess} needs from the server. */
export interface ConnectorAccessDeps extends Pick<
  ConnectorReconciliationServiceOptions,
  'db' | 'registry' | 'bootEpoch' | 'managedAuthority' | 'activity'
> {
  /** The agents registered now; read when a review is made. */
  readonly agents: () => ReadonlyArray<{ id: string; name: string; displayName?: string }>;
  /** Live config: login decides how a change's author is named; `permissions` holds the posture. */
  readonly config: Pick<ConfigManager, 'get' | 'set'>;
  /** Whether the agent id fold holds an agent (DOR-5632); its yes to change an app isn't honoured. */
  readonly heldAgent?: (agentId: string) => boolean;
  /**
   * The agent registry, once it is up, so an agent that leaves takes its yes to change an app
   * with it (DOR-5645). Absent, nothing is swept: with no registry every yes would read as orphaned.
   */
  readonly agentRegistry?: {
    onUnregister(listener: (agentId: string, projectPath: string) => void): void;
  };
}

/** The services {@link createConnectorAccess} builds. */
export interface ConnectorAccess {
  /** Reviews and applies who can use each app. */
  readonly reconciliation: ConnectorReconciliationService;
  /** Keeps levels following their apps; started by the caller. */
  readonly levels: LevelFollower;
  /** Shares connected apps with every agent on a Trusted install. */
  readonly sharing: TrustedConnectionSharing;
  /** Leaves one agent out of an every-agent share (DOR-3961). */
  readonly exclusions: ConnectorGrantExclusionService;
  /** A person's yes for one agent to change things in one app unasked (DOR-5645). */
  readonly allowances: ConnectorAgentAllowanceService;
}

/**
 * Build the services that decide who can use a connected app.
 *
 * @param deps - The connector database, registry, agents, Activity and config.
 */
export function createConnectorAccess(deps: ConnectorAccessDeps): ConnectorAccess {
  upgradeComposioWriteLevels(deps.db);
  // With login off DorkOS cannot tell the app from a program on this
  // computer, so the trail says exactly that rather than "You".
  const writer = (): EveryAgentChangeWriter =>
    deps.config.get('auth')?.enabled === true
      ? { actorType: 'user', actorLabel: 'Your signed-in account' }
      : { actorType: 'user', actorLabel: 'Someone on this computer' };
  const reconciliation = new ConnectorReconciliationService({
    db: deps.db,
    registry: deps.registry,
    bootEpoch: deps.bootEpoch,
    listAgents: () =>
      deps.agents().map((agent) => ({
        agentId: agent.id,
        displayName: agent.displayName ?? agent.name,
      })),
    managedAuthority: deps.managedAuthority,
    activity: deps.activity,
    writer,
  });
  const allowances = new ConnectorAgentAllowanceService({
    db: deps.db,
    agents: deps.agents,
    ...(deps.heldAgent ? { held: deps.heldAgent } : {}),
    activity: deps.activity,
    writer,
  });
  // What a write's preflight reads: the yes it may honour now (DOR-5645, read-only).
  setLiveAllowanceReader((connectionId, agentId) => allowances.liveFor(connectionId, agentId));
  // Security's ruling 1 (DOR-5645): an agent that leaves takes no yes with it, so a later folder
  // under the same id starts with none. The sweep catches agents removed while the server was
  // off, or by the startup pass before this listener existed.
  if (deps.agentRegistry) {
    liftQuietly(() => allowances.stopAllUnregistered());
    deps.agentRegistry.onUnregister((agentId, projectPath) =>
      liftQuietly(() => allowances.stopAllForAgent(agentId, path.basename(projectPath) || agentId))
    );
  }
  return {
    exclusions: new ConnectorGrantExclusionService({
      db: deps.db,
      agents: deps.agents,
      activity: deps.activity,
      writer,
    }),
    allowances,
    reconciliation,
    levels: new LevelFollower({ reconciliation, appVersion: SERVER_VERSION }),
    sharing: new TrustedConnectionSharing({
      db: deps.db,
      config: deps.config,
      reconciliation,
      managedAuthority: deps.managedAuthority,
    }),
  };
}

/** Lift a removed agent's yes; a failure is logged, never thrown into the agent registry. */
function liftQuietly(lift: () => number): void {
  try {
    lift();
  } catch (err) {
    logger.warn('[Connectors] could not lift a removed agent’s yes to change an app', {
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

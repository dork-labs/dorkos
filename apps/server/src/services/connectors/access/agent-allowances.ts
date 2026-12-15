/**
 * A person's yes, set once per agent and per connected app, that lets the agent change chosen
 * things there without a card each time (DOR-5645). Today the one scope is `linear-issues`:
 * issues and comments in the Linear teams the person picks.
 *
 * It is about asking only, never access: the agent still needs its own grant for each action,
 * and nothing here changes a grant. What a live allowance lets through, and what still asks, is
 * decided where the card would be shown.
 *
 * Only a person sets one, and only a person or DorkOS lifts one. `allow` and `stop` take a
 * verified owner, and their only caller is the person-only doors in
 * `owner-access/agent-allowance-capabilities.ts`, which have no MCP surface. DorkOS lifts the yes
 * of an agent that leaves (`stopAllForAgent`, `stopAllUnregistered`), which only takes power
 * away. `agent-allowance-census.test.ts` proves nothing else calls them.
 *
 * @module services/connectors/access/agent-allowances
 */
import { ulid } from 'ulidx';
import {
  and,
  connectionAgentAllowances,
  connections,
  connectorProviderInstances,
  eq,
  isNull,
  type Db,
  type DbTransaction,
} from '@dorkos/db';
import type {
  ConnectorAgentAllowance,
  ConnectorAgentAllowanceChange,
  ConnectorAgentAllowanceRequest,
  ConnectorAgentAllowanceScope,
} from '@dorkos/shared/connector-agent-allowance-schemas';
import {
  everyAgentActivityLink,
  serviceName,
  type EveryAgentActivitySink,
  type EveryAgentChangeWriter,
} from '../every-agent-activity.js';
import type { ConnectorOwnerAuthority } from '../../core/connections-lease/index.js';

/**
 * Event type for an agent's allowance set, changed or lifted.
 *
 * @internal Exported for testing.
 */
export const AGENT_ALLOWANCE_CHANGED_EVENT = 'connectors.agent_allowance_changed';

/**
 * The one app each scope may be set on. Adding a scope or an app is a security decision,
 * reviewed like any other: its writes must stay in the team's own workspace.
 */
const SCOPE_TOOLKIT: Readonly<Record<ConnectorAgentAllowanceScope, string>> = {
  'linear-issues': 'linear',
};

/** Stable refusal codes for allowance changes. */
export type ConnectorAgentAllowanceErrorCode =
  'connection_not_found' | 'agent_not_found' | 'app_not_supported';

/** A secret-free, typed refusal from {@link ConnectorAgentAllowanceService}. */
export class ConnectorAgentAllowanceError extends Error {
  /**
   * Construct one typed refusal.
   *
   * @param code - Stable refusal category.
   * @param message - Person-facing safe explanation.
   */
  constructor(
    readonly code: ConnectorAgentAllowanceErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'ConnectorAgentAllowanceError';
  }
}

/** An agent this computer knows, as the allowance list names it. */
export interface ConnectorAgentAllowanceAgent {
  /** Stable registered agent id. */
  readonly id: string;
  /** Its name. */
  readonly name: string;
  /** The name a person gave it, when there is one. */
  readonly displayName?: string;
}

/** Construction options for {@link ConnectorAgentAllowanceService}. */
export interface ConnectorAgentAllowanceServiceOptions {
  /** Canonical connector database. */
  readonly db: Db;
  /** The agents registered now. */
  readonly agents: () => ReadonlyArray<ConnectorAgentAllowanceAgent>;
  /**
   * Whether the agent id fold holds an agent at the defaults (DOR-5632). A held agent's yes is
   * not honoured. Absent, no agent is held.
   */
  readonly held?: (agentId: string) => boolean;
  /** Activity trail; absent in a process that has none. */
  readonly activity?: EveryAgentActivitySink;
  /** Who is changing it, as honestly as DorkOS can say. */
  readonly writer: () => EveryAgentChangeWriter;
  /** Injectable clock. */
  readonly now?: () => Date;
  /** Injectable id source. */
  readonly createId?: () => string;
}

/** A yes the gate may honour now: what it covers. */
export interface LiveAgentAllowance {
  /** What it covers. */
  readonly scope: ConnectorAgentAllowanceScope;
  /** The teams it covers. */
  readonly teams: readonly string[];
}

/** Who lifts every yes of an agent that left: DorkOS itself, on the agent's removal. */
const AGENT_REMOVED_WRITER: EveryAgentChangeWriter = {
  actorType: 'system',
  actorLabel: 'DorkOS',
};

/** The connection a change was made on. */
interface AllowanceConnection {
  readonly id: string;
  readonly toolkit: string;
  readonly label: string;
}

function ownerColumns(owner: ConnectorOwnerAuthority): { ownerKind: string; ownerId: string } {
  return owner.kind === 'user'
    ? { ownerKind: owner.kind, ownerId: owner.userId }
    : { ownerKind: owner.kind, ownerId: owner.installationId };
}

/** The stored teams, read back; a row that can't be read names none. */
function teamsOf(teamsJson: string): string[] {
  try {
    const parsed: unknown = JSON.parse(teamsJson);
    return Array.isArray(parsed)
      ? parsed.filter((team): team is string => typeof team === 'string' && team.trim() !== '')
      : [];
  } catch {
    return [];
  }
}

/** Two team lists name the same teams, in any order. */
function sameTeams(a: readonly string[], b: readonly string[]): boolean {
  const left = [...a].sort();
  const right = [...b].sort();
  return left.length === right.length && left.every((team, index) => team === right[index]);
}

/** Sets, changes, lifts and lists the agents a person lets change things in an app unasked. */
export class ConnectorAgentAllowanceService {
  private readonly db: Db;
  private readonly agents: () => ReadonlyArray<ConnectorAgentAllowanceAgent>;
  private readonly held: (agentId: string) => boolean;
  private readonly activity: EveryAgentActivitySink | undefined;
  private readonly writer: () => EveryAgentChangeWriter;
  private readonly now: () => Date;
  private readonly createId: () => string;

  /** Construct the service from current process authority. */
  constructor(options: ConnectorAgentAllowanceServiceOptions) {
    this.db = options.db;
    this.agents = options.agents;
    this.held = options.held ?? (() => false);
    this.activity = options.activity;
    this.writer = options.writer;
    this.now = options.now ?? (() => new Date());
    this.createId = options.createId ?? ulid;
  }

  /**
   * One connection's live allowances, oldest first.
   *
   * @param owner - The verified connection owner.
   * @param connectionId - The connection.
   */
  list(owner: ConnectorOwnerAuthority, connectionId: string): ConnectorAgentAllowance[] {
    this.requireConnection(this.db, owner, connectionId);
    const names = new Map(this.agents().map((agent) => [agent.id, agent]));
    return this.db
      .select({
        agentId: connectionAgentAllowances.agentId,
        scope: connectionAgentAllowances.scope,
        teamsJson: connectionAgentAllowances.teamsJson,
        createdAt: connectionAgentAllowances.createdAt,
      })
      .from(connectionAgentAllowances)
      .where(
        and(
          eq(connectionAgentAllowances.connectionId, connectionId),
          isNull(connectionAgentAllowances.revokedAt)
        )
      )
      .orderBy(connectionAgentAllowances.createdAt)
      .all()
      .map((row) => {
        const agent = names.get(row.agentId);
        return {
          agentId: row.agentId,
          displayName: agent ? (agent.displayName ?? agent.name) : null,
          scope: row.scope,
          teams: teamsOf(row.teamsJson),
          createdAt: row.createdAt,
        };
      });
  }

  /**
   * Let one agent change things in one app unasked, within a scope and its teams. Setting the
   * same teams again changes nothing; other teams lift the live row and add a new one, so every
   * version stays on record.
   *
   * Only the person-only door calls this. Never call it from anything an agent can reach.
   *
   * @param owner - The verified connection owner.
   * @param connectionId - The connection; its app must be the scope's.
   * @param agentId - The agent; must be registered here.
   * @param request - The scope and its teams, already checked against the shared schema.
   */
  async allow(
    owner: ConnectorOwnerAuthority,
    connectionId: string,
    agentId: string,
    request: ConnectorAgentAllowanceRequest
  ): Promise<ConnectorAgentAllowanceChange> {
    const agent = this.requireAgent(agentId);
    const writer = this.writer();
    const now = this.now().toISOString();
    const { scope, teams } = request;
    const result = this.db.transaction((tx) => {
      const connection = this.requireConnection(tx, owner, connectionId);
      if (connection.toolkit.toLowerCase() !== SCOPE_TOOLKIT[scope]) {
        throw new ConnectorAgentAllowanceError(
          'app_not_supported',
          'Agents always ask before changing things in this app.'
        );
      }
      const live = this.liveAllowance(tx, connectionId, agentId, scope);
      if (live && sameTeams(teamsOf(live.teamsJson), teams)) return { connection, changed: false };
      const by = ownerColumns(owner).ownerId;
      if (live) {
        tx.update(connectionAgentAllowances)
          .set({ revokedAt: now, revokedBy: by })
          .where(eq(connectionAgentAllowances.id, live.id))
          .run();
      }
      tx.insert(connectionAgentAllowances)
        .values({
          id: this.createId(),
          agentId,
          connectionId,
          scope,
          teamsJson: JSON.stringify(teams),
          createdBy: by,
          createdAt: now,
        })
        .run();
      return { connection, changed: true };
    });
    const change = { connectionId, agentId, scope, teams: [...teams], allowed: true };
    if (result.changed) await this.record(writer, result.connection, agent, change);
    return { ...change, changed: result.changed };
  }

  /**
   * Lift one agent's allowance on one app, so its writes there ask again. Lifting one that is
   * not set changes nothing.
   *
   * @param owner - The verified connection owner.
   * @param connectionId - The connection.
   * @param agentId - The agent.
   * @param scope - Which allowance; the one scope today.
   */
  async stop(
    owner: ConnectorOwnerAuthority,
    connectionId: string,
    agentId: string,
    scope: ConnectorAgentAllowanceScope = 'linear-issues'
  ): Promise<ConnectorAgentAllowanceChange> {
    const writer = this.writer();
    const now = this.now().toISOString();
    const result = this.db.transaction((tx) => {
      const connection = this.requireConnection(tx, owner, connectionId);
      const live = this.liveAllowance(tx, connectionId, agentId, scope);
      if (!live) return { connection, changed: false };
      tx.update(connectionAgentAllowances)
        .set({ revokedAt: now, revokedBy: ownerColumns(owner).ownerId })
        .where(eq(connectionAgentAllowances.id, live.id))
        .run();
      return { connection, changed: true };
    });
    const change = { connectionId, agentId, scope, teams: [], allowed: false };
    if (result.changed) {
      const agent = this.agents().find((candidate) => candidate.id === agentId);
      await this.record(writer, result.connection, agent ?? { id: agentId, name: agentId }, change);
    }
    return { ...change, changed: result.changed };
  }

  /**
   * The yes the gate may honour now for one agent on one connection, or `undefined`. Fails
   * closed (Security's ruling 1, DOR-5645): only for an agent registered now that the agent id
   * fold doesn't hold, on a connection that is live, connected and not paused, whose app is
   * the scope's. So a folder re-registered under a copied id never inherits a yes.
   *
   * @param connectionId - The connection the call was authorized for.
   * @param agentId - The calling agent, as the authorization named it.
   */
  liveFor(connectionId: string, agentId: string): LiveAgentAllowance | undefined {
    if (!this.agents().some((agent) => agent.id === agentId) || this.held(agentId)) {
      return undefined;
    }
    const row = this.db
      .select({
        scope: connectionAgentAllowances.scope,
        teamsJson: connectionAgentAllowances.teamsJson,
        toolkit: connections.toolkit,
      })
      .from(connectionAgentAllowances)
      .innerJoin(connections, eq(connections.id, connectionAgentAllowances.connectionId))
      .where(
        and(
          eq(connectionAgentAllowances.connectionId, connectionId),
          eq(connectionAgentAllowances.agentId, agentId),
          isNull(connectionAgentAllowances.revokedAt),
          isNull(connections.removedAt),
          eq(connections.enabled, true),
          eq(connections.lifecycleState, 'connected')
        )
      )
      .get();
    if (!row || row.toolkit.toLowerCase() !== SCOPE_TOOLKIT[row.scope]) return undefined;
    const teams = teamsOf(row.teamsJson);
    return teams.length > 0 ? { scope: row.scope, teams } : undefined;
  }

  /**
   * Lift every live yes of an agent that left (Security's ruling 1, DOR-5645), with one Activity
   * line each. Called when the agent is unregistered; a later agent under the same id starts
   * with none.
   *
   * @param agentId - The agent that left.
   * @param agentName - What to call it in the Activity line: its folder's name, since the agent
   *   is gone by now. Its id when unknown.
   * @returns How many were lifted.
   */
  stopAllForAgent(agentId: string, agentName: string = agentId): number {
    const now = this.now().toISOString();
    const lifted = this.db.transaction((tx) => {
      const live = tx
        .select({
          id: connectionAgentAllowances.id,
          scope: connectionAgentAllowances.scope,
          connectionId: connections.id,
          toolkit: connections.toolkit,
          label: connections.label,
          removedAt: connections.removedAt,
        })
        .from(connectionAgentAllowances)
        .innerJoin(connections, eq(connections.id, connectionAgentAllowances.connectionId))
        .where(
          and(
            eq(connectionAgentAllowances.agentId, agentId),
            isNull(connectionAgentAllowances.revokedAt)
          )
        )
        .all();
      for (const row of live) {
        tx.update(connectionAgentAllowances)
          .set({ revokedAt: now, revokedBy: 'dorkos:agent-removed' })
          .where(eq(connectionAgentAllowances.id, row.id))
          .run();
      }
      return live;
    });
    // An app the person already removed gets no line: there is nothing left to tell them about.
    for (const row of lifted.filter((entry) => entry.removedAt === null)) {
      const connection = { id: row.connectionId, toolkit: row.toolkit, label: row.label };
      const change = {
        connectionId: row.connectionId,
        agentId,
        scope: row.scope,
        teams: [],
        allowed: false,
      };
      void this.record(
        AGENT_REMOVED_WRITER,
        connection,
        { id: agentId, name: agentName },
        change,
        'agent_removed'
      );
    }
    return lifted.length;
  }

  /**
   * Lift every live yes whose agent is not registered now: the boot sweep for an agent removed
   * while the server was off, or by the startup pass before {@link stopAllForAgent} was listening
   * (Security's ruling 1, DOR-5645). Call it only once the agent registry is up, or every yes
   * would read as orphaned.
   *
   * @returns How many were lifted.
   */
  stopAllUnregistered(): number {
    const registered = new Set(this.agents().map((agent) => agent.id));
    const orphaned = this.db
      .selectDistinct({ agentId: connectionAgentAllowances.agentId })
      .from(connectionAgentAllowances)
      .where(isNull(connectionAgentAllowances.revokedAt))
      .all()
      .map((row) => row.agentId)
      .filter((agentId) => !registered.has(agentId));
    return orphaned.reduce((count, agentId) => count + this.stopAllForAgent(agentId), 0);
  }

  private liveAllowance(
    tx: DbTransaction,
    connectionId: string,
    agentId: string,
    scope: ConnectorAgentAllowanceScope
  ) {
    return tx
      .select({ id: connectionAgentAllowances.id, teamsJson: connectionAgentAllowances.teamsJson })
      .from(connectionAgentAllowances)
      .where(
        and(
          eq(connectionAgentAllowances.connectionId, connectionId),
          eq(connectionAgentAllowances.agentId, agentId),
          eq(connectionAgentAllowances.scope, scope),
          isNull(connectionAgentAllowances.revokedAt)
        )
      )
      .get();
  }

  private requireAgent(agentId: string): ConnectorAgentAllowanceAgent {
    const agent = this.agents().find((candidate) => candidate.id === agentId);
    if (!agent) throw new ConnectorAgentAllowanceError('agent_not_found', 'Agent not found.');
    return agent;
  }

  private requireConnection(
    db: Db | DbTransaction,
    owner: ConnectorOwnerAuthority,
    connectionId: string
  ): AllowanceConnection {
    const expected = ownerColumns(owner);
    const row = db
      .select({
        id: connections.id,
        toolkit: connections.toolkit,
        label: connections.label,
        ownerKind: connectorProviderInstances.ownerKind,
        ownerId: connectorProviderInstances.ownerId,
      })
      .from(connections)
      .innerJoin(
        connectorProviderInstances,
        eq(connectorProviderInstances.id, connections.providerInstanceId)
      )
      .where(and(eq(connections.id, connectionId), isNull(connections.removedAt)))
      .get();
    if (!row || row.ownerKind !== expected.ownerKind || row.ownerId !== expected.ownerId) {
      throw new ConnectorAgentAllowanceError('connection_not_found', 'Connection not found.');
    }
    return { id: row.id, toolkit: row.toolkit, label: row.label };
  }

  private async record(
    writer: EveryAgentChangeWriter,
    connection: AllowanceConnection,
    agent: ConnectorAgentAllowanceAgent,
    change: Omit<ConnectorAgentAllowanceChange, 'changed'>,
    reason?: 'agent_removed'
  ): Promise<void> {
    if (!this.activity) return;
    const app = `${serviceName(connection.toolkit)} (${connection.label})`;
    const agentName = agent.displayName ?? agent.name;
    await this.activity.emit({
      actorType: writer.actorType,
      actorLabel: writer.actorLabel,
      ...(writer.actorId ? { actorId: writer.actorId } : {}),
      category: 'permissions',
      eventType: AGENT_ALLOWANCE_CHANGED_EVENT,
      resourceType: 'connection',
      resourceId: connection.id,
      resourceLabel: app,
      summary: change.allowed
        ? `Let ${agentName} change issues in ${app} without asking`
        : reason === 'agent_removed'
          ? `Took back a removed agent's yes to change issues in ${app}`
          : `${agentName} asks again before changing issues in ${app}`,
      linkPath: everyAgentActivityLink(connection.id),
      metadata: {
        connectionId: connection.id,
        agentId: agent.id,
        scope: change.scope,
        allowed: change.allowed,
        teams: change.teams,
        ...(reason ? { reason } : {}),
      },
    });
  }
}

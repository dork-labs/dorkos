/**
 * The Linear teams one agent can see on one of the owner's accounts (DOR-5645), for the person's
 * team picker on the Connections page. Read for the person, through the person-only door
 * `connectors.list_allowance_teams`, never for an agent.
 *
 * It runs Linear's own "list teams" read through the broker, as the owner, under the agent the
 * person picked: so it runs only with that agent's own Read grant, and a team it lists is one that
 * agent can reach. It:
 *
 * - runs only on a Linear account the owner holds (the broker rechecks the owner and the grant);
 * - never runs a paid read;
 * - marks no turn and reaches no model: there is no turn, and the answer goes to the person alone;
 * - keeps only each team's id, name and key from the app's answer, cut to size.
 *
 * Why the core: only the core holds the person's yes and the agent's grants it is checked against
 * (AGENTS.md, "Where the system is going", rule 1).
 *
 * @module services/connectors/access/allowance-teams
 */
import { and, connections, connectorOperationRevisions, desc, eq, type Db } from '@dorkos/db';
import {
  ConnectorExecutionTargetSchema,
  isPaidOperation,
  type ConnectorExecutionTarget,
} from '@dorkos/shared/connector-schemas';
import {
  AGENT_ALLOWANCE_TOOLKIT,
  type ConnectorAllowanceTeam,
  type ConnectorAllowanceTeams,
} from '@dorkos/shared/connector-agent-allowance-schemas';
import type {
  ConnectorOwnerAuthority,
  ServerPrincipalProof,
} from '../../core/connections-lease/index.js';
import { mintOwnerReadPrincipal } from '../principal/owner-read-principals.js';
import type { AuthorizedConnectorExecution } from '../execution/authorization-service.js';

/** Linear's reads that list teams, newest name first. */
const TEAM_LIST_SLUGS = ['LINEAR_LIST_LINEAR_TEAMS', 'LINEAR_GET_ALL_LINEAR_TEAMS'];

/** How many of a read's newest revisions are tried for one the agent may run. */
const REVISIONS_TRIED = 5;

/** How long the read may take. */
const READ_TIMEOUT_MS = 10_000;

/** The most teams one answer keeps. */
const MAX_TEAMS = 250;

/** The longest name or key kept. */
const MAX_TEXT = 200;

/**
 * Control, zero-width, text-direction and tag characters, which could make one name look like
 * another in a picker that grants writes.
 */
const HIDDEN = /[\p{Cc}\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]/gu;

/** A name or key as the person sees it: visible characters only, trimmed and cut to size. */
const shown = (text: string) => text.replace(HIDDEN, '').trim().slice(0, MAX_TEXT);

/** A Linear team id. */
const TEAM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Every team the agent can see, before the door pages them. */
export type AllowanceTeamsRead = Omit<ConnectorAllowanceTeams, 'nextCursor'>;

/** What the read needs: the same authorization, broker and database the allowance reads use. */
export interface AllowanceTeamReadDeps {
  /** Prepares one read as the named agent, rechecking the owner, the account and the grant. */
  readonly authorization: {
    prepare(input: {
      capabilityId: 'connectors.execute_read';
      target: ConnectorExecutionTarget;
      principal: ServerPrincipalProof;
      requestedAgentId: string;
    }): Promise<AuthorizedConnectorExecution>;
  };
  /** Runs one prepared read, with its usage record. */
  readonly broker: {
    execute(input: {
      capabilityId: 'connectors.execute_read';
      target: ConnectorExecutionTarget;
      principal: ServerPrincipalProof;
      authorityBinding: AuthorizedConnectorExecution['authorityBinding'];
      requestedAgentId: string;
      surface: 'rest';
      signal: AbortSignal;
    }): Promise<{ result: { status: string; data?: unknown } }>;
  };
  /** The connector database. */
  readonly db: Db;
}

/**
 * The teams `agentId` can see on `connectionId`, for its owner.
 *
 * @param deps - The authorization, broker and database.
 * @param owner - The owner the account-decision bar resolved.
 * @param connectionId - The owner's Linear account.
 * @param agentId - The agent the person picked.
 */
export async function listAllowanceTeams(
  deps: AllowanceTeamReadDeps,
  owner: ConnectorOwnerAuthority,
  connectionId: string,
  agentId: string
): Promise<AllowanceTeamsRead> {
  const answer = (teams: ConnectorAllowanceTeam[] | null): AllowanceTeamsRead =>
    teams
      ? { connectionId, agentId, available: true, teams }
      : { connectionId, agentId, available: false, teams: [] };

  const account = deps.db
    .select({ providerInstanceId: connections.providerInstanceId, toolkit: connections.toolkit })
    .from(connections)
    .where(eq(connections.id, connectionId))
    .get();
  if (!account?.providerInstanceId || account.toolkit.toLowerCase() !== AGENT_ALLOWANCE_TOOLKIT) {
    return answer(null);
  }

  const principal = mintOwnerReadPrincipal(owner);
  for (const slug of TEAM_LIST_SLUGS) {
    const revisions = deps.db
      .select({ id: connectorOperationRevisions.id })
      .from(connectorOperationRevisions)
      .where(
        and(
          eq(connectorOperationRevisions.providerInstanceId, account.providerInstanceId),
          eq(connectorOperationRevisions.toolkit, account.toolkit),
          eq(connectorOperationRevisions.operationSlug, slug),
          eq(connectorOperationRevisions.capabilityClassification, 'read')
        )
      )
      .orderBy(desc(connectorOperationRevisions.discoveredAt))
      .limit(REVISIONS_TRIED)
      .all();
    for (const { id } of revisions) {
      const target = ConnectorExecutionTargetSchema.parse({
        connectionId,
        operationRevisionId: id,
        arguments: {},
      });
      let prepared: AuthorizedConnectorExecution;
      try {
        // Rechecks the owner, the account and the agent's own Read grant on this revision.
        prepared = await deps.authorization.prepare({
          capabilityId: 'connectors.execute_read',
          target,
          principal,
          requestedAgentId: agentId,
        });
      } catch {
        continue; // No read grant on this revision: try the next.
      }
      // Decided on the action alone: the spend gate waves every person's call through.
      if (isPaidOperation(prepared.operation)) return answer(null);
      try {
        const response = await deps.broker.execute({
          capabilityId: 'connectors.execute_read',
          target,
          principal,
          authorityBinding: prepared.authorityBinding,
          requestedAgentId: agentId,
          surface: 'rest',
          signal: AbortSignal.timeout(READ_TIMEOUT_MS),
        });
        return answer(response.result.status === 'success' ? teamsIn(response.result.data) : null);
      } catch {
        return answer(null);
      }
    }
  }
  return answer(null);
}

/**
 * The teams in an app's answer, or `null` when it holds none. The answer's shape isn't promised,
 * so this takes the first list of objects with a team id and a name, a few levels down (`teams`,
 * `nodes`, `data`), and keeps only those three fields.
 *
 * @param data - The read's data, untrusted.
 * @internal Exported for testing.
 */
export function teamsIn(data: unknown): ConnectorAllowanceTeam[] | null {
  const list = firstTeamList(data, 0);
  if (!list) return null;
  const seen = new Set<string>();
  const teams: ConnectorAllowanceTeam[] = [];
  for (const item of list) {
    const team = asTeam(item);
    if (!team || seen.has(team.id)) continue;
    seen.add(team.id);
    teams.push(team);
    if (teams.length === MAX_TEAMS) break;
  }
  return teams.length > 0 ? teams.sort((a, b) => a.name.localeCompare(b.name)) : null;
}

function firstTeamList(value: unknown, depth: number): unknown[] | null {
  if (depth > 4 || value === null || typeof value !== 'object') return null;
  if (Array.isArray(value)) return value.some((item) => asTeam(item)) ? value : null;
  for (const child of Object.values(value)) {
    const found = firstTeamList(child, depth + 1);
    if (found) return found;
  }
  return null;
}

function asTeam(value: unknown): ConnectorAllowanceTeam | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const { id, name, key } = value as Record<string, unknown>;
  if (typeof id !== 'string' || !TEAM_ID.test(id)) return null;
  const visible = typeof name === 'string' ? shown(name) : '';
  if (visible === '') return null;
  const shortKey = typeof key === 'string' ? shown(key) : '';
  return { id, name: visible, key: shortKey === '' ? null : shortKey };
}

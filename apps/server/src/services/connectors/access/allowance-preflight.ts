/**
 * What the connector preflight reads for an agent's allowance (DOR-5645): whether the person's yes
 * is live for this agent, which teams this write or archive touches, and how many calls of its kind
 * the agent made on this connection in the last hour. The rule that decides on them is
 * `core/prompts/agent-allowance.ts`; this file only reads.
 *
 * ## The team pre-read (Security, Dec 4)
 *
 * A write that names an issue or a comment, not a team, has its team read from the app right
 * before the write, through the broker, as the same agent with the same principal. So it runs only
 * under the agent's own Read access: an agent with no read grant gets a refusal here, and the write
 * asks. The read:
 *
 * - is never handed to the model and never marks the turn: nothing here calls the turn's mark;
 * - keeps only one field, the team's id (or for a comment, its issue's id), from untrusted text;
 * - asks on any failure: a refusal, a paid read, a timeout, an answer with no team.
 *
 * An archive reads its issue's team the same way. A comment update reads comment → issue → team. A move (`teamId` on an update) must name an
 * allowed team as well as the issue's current one. An id that is not one plain string asks.
 *
 * @module services/connectors/access/allowance-preflight
 */
import {
  and,
  connectorOperationRevisions,
  connectorUsageAttempts,
  count,
  desc,
  eq,
  gt,
  type Db,
} from '@dorkos/db';
import {
  ConnectorExecutionTargetSchema,
  type ConnectorExecutionTarget,
} from '@dorkos/shared/connector-schemas';
import type { CapabilityPreflightResult } from '../../core/capabilities/index.js';
import type { ServerPrincipalProof } from '../../core/connections-lease/index.js';
import {
  type AgentAllowanceTool,
  AGENT_ALLOWANCE_ARCHIVE_OPERATION,
  AGENT_ALLOWANCE_ARCHIVES_PER_HOUR,
  AGENT_ALLOWANCE_TOOLKIT,
  AGENT_ALLOWANCE_WRITE_OPERATIONS,
  AGENT_ALLOWANCE_WRITES_PER_HOUR,
} from '@dorkos/shared/connector-agent-allowance-schemas';
import type { AgentAllowanceWrite } from '../../core/prompts/agent-allowance.js';
import type { LiveAgentAllowance } from './agent-allowances.js';
import { spendPreflightFor } from '../spending/spend-gate.js';
import type { AuthorizedConnectorExecution } from '../execution/authorization-service.js';
import { preflightResultOf } from '../execution/reaches-outside.js';
import { teamWriteFactOf } from './team-write-preflight.js';

/** The two reads the team check makes, by exact name. */
const READ_ISSUE = 'LINEAR_GET_LINEAR_ISSUE';
const READ_COMMENT = 'LINEAR_GET_COMMENT';

/** How long one pre-read may take before the write asks instead. */
const READ_TIMEOUT_MS = 10_000;

/** One rolling hour, for the cap. */
const HOUR_MS = 60 * 60_000;

/** How many of a read's newest revisions are tried for one the agent may run. */
const READ_REVISIONS_TRIED = 5;

/** The live yes, by connection and agent; wired by the access composition. */
let liveFor: (connectionId: string, agentId: string) => LiveAgentAllowance | undefined = () =>
  undefined;

/**
 * Wire the reader of a person's live yes (`ConnectorAgentAllowanceService.liveFor`). Unwired, no
 * agent has one, so every write asks.
 *
 * @param reader - Answers for one connection and agent.
 */
export function setLiveAllowanceReader(
  reader: (connectionId: string, agentId: string) => LiveAgentAllowance | undefined
): void {
  liveFor = reader;
}

/** The two tools an allowance covers calls of: a write, or a destructive call (an archive). */
export type AllowanceTool = AgentAllowanceTool;

/** What the preflight needs to read an allowance. */
export interface AllowancePreflightDeps {
  /** Prepares one call as the agent, rechecking every grant. */
  readonly authorization: {
    prepare(input: {
      capabilityId: 'connectors.execute_read' | AllowanceTool;
      target: ConnectorExecutionTarget;
      principal: ServerPrincipalProof;
      requestedAgentId?: string;
    }): Promise<AuthorizedConnectorExecution>;
  };
  /** Runs one prepared call, with its usage record. */
  readonly broker: {
    execute(input: {
      capabilityId: 'connectors.execute_read';
      target: ConnectorExecutionTarget;
      principal: ServerPrincipalProof;
      authorityBinding: AuthorizedConnectorExecution['authorityBinding'];
      requestedAgentId?: string;
      surface: 'mcp';
      signal: AbortSignal;
    }): Promise<{ result: { status: string; data?: unknown } }>;
  };
  /** The connector database. */
  readonly db: Db;
  /**
   * Who started the chat's chain (`core/prompts/agent-allowance.ts` `allowanceChainOriginOf`). No
   * team is read unless it answers `team`, since the write asks anyway. Absent, none is read.
   */
  readonly origin?: (sessionId: string | undefined) => string;
  /** The clock, for tests. */
  readonly now?: () => Date;
}

/**
 * A write or destructive tool's preflight with what an allowance and the owner's team-writes rule
 * are decided on: the ordinary preflight result, plus the `allowance` and `teamWrite` facts. The one function both the DorkOS gate and a
 * runtime's own gate run, so they decide on the same facts.
 *
 * @param deps - The services it reads through.
 * @param tool - The tool the call runs.
 * @param target - The tool's parsed input.
 * @param principal - The turn's verified principal.
 * @param requestedAgentId - The agent a program or person named, when one did.
 */
export async function preflightWithAllowance(
  deps: AllowancePreflightDeps,
  tool: AllowanceTool,
  target: ConnectorExecutionTarget,
  principal: ServerPrincipalProof,
  requestedAgentId?: string
): Promise<CapabilityPreflightResult> {
  const authorized = await deps.authorization.prepare({
    capabilityId: tool,
    target,
    principal,
    ...(requestedAgentId ? { requestedAgentId } : {}),
  });
  const allowance = await allowanceFactOf(deps, authorized, principal, requestedAgentId);
  const teamWrite = await teamWriteFactOf(deps.db, tool, authorized, principal);
  return { ...preflightResultOf(authorized, deps.db), allowance, teamWrite };
}

async function allowanceFactOf(
  deps: AllowancePreflightDeps,
  authorized: AuthorizedConnectorExecution,
  principal: ServerPrincipalProof,
  requestedAgentId: string | undefined
): Promise<AgentAllowanceWrite> {
  const { operation, agentId } = authorized;
  const { connectionId } = authorized.authorityBinding.approvalScope;
  const live = liveFor(connectionId, agentId);
  const fact: AgentAllowanceWrite = {
    toolkit: operation.toolkit,
    slug: operation.operationSlug,
    classification: operation.capabilityClassification,
    allowedTeams: live?.teams,
    touchedTeams: undefined,
    writesLastHour: 0,
  };
  const archive =
    operation.capabilityClassification === 'destructive' &&
    operation.operationSlug === AGENT_ALLOWANCE_ARCHIVE_OPERATION;
  const write =
    operation.capabilityClassification === 'write' &&
    AGENT_ALLOWANCE_WRITE_OPERATIONS.includes(operation.operationSlug);
  const covered =
    live !== undefined &&
    (archive || write) &&
    operation.toolkit.toLowerCase() === AGENT_ALLOWANCE_TOOLKIT;
  if (!covered) return fact;
  // A call that will ask anyway spends no read: a chain nobody on the team started.
  if (deps.origin?.(authorized.authorityBinding.approvalScope.sessionId) !== 'team') return fact;
  const writesLastHour = callsInLastHour(deps, agentId, connectionId, archive);
  const cap = archive ? AGENT_ALLOWANCE_ARCHIVES_PER_HOUR : AGENT_ALLOWANCE_WRITES_PER_HOUR;
  // Over the cap it asks whatever the team: no read is spent on it.
  if (writesLastHour >= cap) return { ...fact, writesLastHour };
  const read = (slug: string, args: Record<string, unknown>) =>
    readOne(deps, authorized, principal, requestedAgentId, slug, args);
  const touchedTeams = await teamsTouched(operation.operationSlug, authorized.arguments, read);
  return { ...fact, writesLastHour, ...(touchedTeams ? { touchedTeams } : {}) };
}

/**
 * One id argument, when it is one plain, non-empty string; anything else (an array) asks.
 *
 * @param value - The argument.
 */
export function oneId(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/**
 * A plain object's field, or `undefined`.
 *
 * @param value - The object, untrusted.
 * @param key - The field.
 */
export function field(value: unknown, key: string): unknown {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/** Runs one read as the same agent, and answers its data, or `undefined` on any failure. */
export type ReadOne = (slug: string, args: Record<string, unknown>) => Promise<unknown>;

/**
 * The issue's team id, read from the app now, or `undefined`.
 *
 * @param read - Runs one read as the same agent.
 * @param issueId - The issue's id or identifier.
 */
export async function issueTeam(read: ReadOne, issueId: string): Promise<string | undefined> {
  return oneId(
    field(field(field(await read(READ_ISSUE, { issue_id: issueId }), 'issue'), 'team'), 'id')
  );
}

/**
 * The issue a comment is on, read from the app now, or `undefined`.
 *
 * @param read - Runs one read as the same agent.
 * @param commentId - The comment's id.
 */
export async function commentIssue(read: ReadOne, commentId: string): Promise<string | undefined> {
  return oneId(field(field(await read(READ_COMMENT, { id: commentId }), 'issue'), 'id'));
}

/** The one argument each covered write may name a team by; any other team-like key asks. */
const TEAM_KEY: Readonly<Record<string, string | undefined>> = {
  // An archive names no team: any team-like key on it asks.
  LINEAR_CREATE_LINEAR_ISSUE: 'team_id',
  LINEAR_UPDATE_ISSUE: 'teamId',
};

/** Every team one write or archive touches, or `undefined` when any of them can't be told. */
async function teamsTouched(
  slug: string,
  args: Record<string, unknown>,
  read: ReadOne
): Promise<string[] | undefined> {
  // A team named under a key this check doesn't read (a move as `team_id`, say) asks. So does a
  // write that names a trash, archive or delete field: trash never rides the allowance (Security).
  if (
    Object.keys(args).some(
      (key) => (/team/i.test(key) && key !== TEAM_KEY[slug]) || /trash|archiv|delet/i.test(key)
    )
  ) {
    return undefined;
  }
  if (slug === 'LINEAR_CREATE_LINEAR_ISSUE') {
    const team = oneId(args.team_id);
    return team ? [team] : undefined;
  }
  if (slug === 'LINEAR_UPDATE_ISSUE') {
    const issueId = oneId(args.issueId);
    // A move names a second team, which must be allowed too.
    if (!issueId || (args.teamId !== undefined && !oneId(args.teamId))) return undefined;
    const current = await issueTeam(read, issueId);
    if (!current) return undefined;
    const moveTo = oneId(args.teamId);
    return moveTo && moveTo !== current ? [current, moveTo] : [current];
  }
  if (slug === AGENT_ALLOWANCE_ARCHIVE_OPERATION) {
    const issueId = oneId(args.issue_id);
    const team = issueId ? await issueTeam(read, issueId) : undefined;
    return team ? [team] : undefined;
  }
  if (slug === 'LINEAR_CREATE_LINEAR_COMMENT') {
    const issueId = oneId(args.issueId);
    const team = issueId ? await issueTeam(read, issueId) : undefined;
    return team ? [team] : undefined;
  }
  if (slug === 'LINEAR_UPDATE_LINEAR_COMMENT') {
    const commentId = oneId(args.comment_id);
    if (!commentId) return undefined;
    const issueId = await commentIssue(read, commentId);
    const team = issueId ? await issueTeam(read, issueId) : undefined;
    return team ? [team] : undefined;
  }
  return undefined;
}

/**
 * Run one read as the same agent through the broker, and hand back its data, or `undefined` on
 * any failure. Tries the read's newest revisions until one this agent may run; a paid one is
 * never run. It never marks a turn and never reaches the model: only the caller reads its answer.
 *
 * @param deps - The authorization, broker and database.
 * @param write - The call this read is made for, prepared as the agent: its connection and app.
 * @param principal - The turn's verified principal.
 * @param requestedAgentId - The agent a program or person named, when one did.
 * @param slug - The read's exact name.
 * @param args - The read's arguments.
 */
export async function readOne(
  deps: Pick<AllowancePreflightDeps, 'authorization' | 'broker' | 'db'>,
  write: AuthorizedConnectorExecution,
  principal: ServerPrincipalProof,
  requestedAgentId: string | undefined,
  slug: string,
  args: Record<string, unknown>
): Promise<unknown> {
  const { connectionId } = write.authorityBinding.approvalScope;
  const revisions = deps.db
    .select({ id: connectorOperationRevisions.id })
    .from(connectorOperationRevisions)
    .where(
      and(
        eq(connectorOperationRevisions.providerInstanceId, write.operation.providerInstanceId),
        eq(connectorOperationRevisions.toolkit, write.operation.toolkit),
        eq(connectorOperationRevisions.operationSlug, slug),
        eq(connectorOperationRevisions.capabilityClassification, 'read')
      )
    )
    .orderBy(desc(connectorOperationRevisions.discoveredAt))
    .limit(READ_REVISIONS_TRIED)
    .all();
  const agent = requestedAgentId ? { requestedAgentId } : {};
  for (const { id } of revisions) {
    const target = ConnectorExecutionTargetSchema.parse({
      connectionId,
      operationRevisionId: id,
      arguments: args,
    });
    let prepared: AuthorizedConnectorExecution;
    try {
      prepared = await deps.authorization.prepare({
        capabilityId: 'connectors.execute_read',
        target,
        principal,
        ...agent,
      });
    } catch {
      continue; // No read grant on this revision: try the next.
    }
    if (spendPreflightFor(prepared) !== undefined) return undefined;
    try {
      const response = await deps.broker.execute({
        capabilityId: 'connectors.execute_read',
        target,
        principal,
        authorityBinding: prepared.authorityBinding,
        ...agent,
        surface: 'mcp',
        signal: AbortSignal.timeout(READ_TIMEOUT_MS),
      });
      return response.result.status === 'success' ? response.result.data : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * This agent's calls of one kind on this connection in the last hour, first attempts only: write
 * calls, or archives (`LINEAR_ARCHIVE_ISSUE` alone, so a carded delete never counts).
 */
function callsInLastHour(
  deps: AllowancePreflightDeps,
  agentId: string,
  connectionId: string,
  archives: boolean
): number {
  const since = new Date((deps.now?.() ?? new Date()).getTime() - HOUR_MS).toISOString();
  const kind = archives
    ? and(
        eq(connectorOperationRevisions.capabilityClassification, 'destructive'),
        eq(connectorOperationRevisions.operationSlug, AGENT_ALLOWANCE_ARCHIVE_OPERATION)
      )
    : eq(connectorOperationRevisions.capabilityClassification, 'write');
  const row = deps.db
    .select({ n: count() })
    .from(connectorUsageAttempts)
    .innerJoin(
      connectorOperationRevisions,
      eq(connectorOperationRevisions.id, connectorUsageAttempts.operationRevisionId)
    )
    .where(
      and(
        eq(connectorUsageAttempts.agentId, agentId),
        eq(connectorUsageAttempts.connectionId, connectionId),
        eq(connectorUsageAttempts.attemptIndex, 1),
        gt(connectorUsageAttempts.startedAt, since),
        kind
      )
    )
    .get();
  return row?.n ?? 0;
}

/**
 * A tool's own preflight, for a runtime's gate that is asked before the tool runs
 * (`runtimes/allowance-card.ts`). An input that is not a target throws, which keeps the card.
 *
 * @param deps - The same services the tool's preflight reads through.
 */
export function allowancePreflightFor(
  deps: AllowancePreflightDeps
): (
  principal: ServerPrincipalProof,
  tool: AllowanceTool | 'connectors.execute_read',
  input: unknown
) => Promise<CapabilityPreflightResult> {
  return async (principal, tool, input) => {
    const target = ConnectorExecutionTargetSchema.parse(input);
    if (tool !== 'connectors.execute_read') {
      return preflightWithAllowance(deps, tool, target, principal);
    }
    const read = await deps.authorization.prepare({ capabilityId: tool, target, principal });
    return preflightResultOf(read, deps.db);
  };
}

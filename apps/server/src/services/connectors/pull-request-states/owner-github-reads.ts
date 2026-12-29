/**
 * One GitHub read for the owner (DOR-5458), the way the team picker reads Linear
 * (`access/allowance-teams.ts`): as the person, under one of the person's agents, through the
 * authorization and the broker. `prepare` decides who has access, and the broker checks again just
 * before it sends. It never runs a paid read.
 *
 * @module services/connectors/pull-request-states/owner-github-reads
 */
import {
  and,
  asc,
  connectionOperationGrants,
  connections,
  connectorOperationRevisions,
  desc,
  eq,
  isNull,
  type Db,
} from '@dorkos/db';
import { ConnectorExecutionTargetSchema, isPaidOperation } from '@dorkos/shared/connector-schemas';
import type { ConnectorOwnerAuthority } from '../../core/connections-lease/index.js';
import type {
  AuthorizedConnectorExecution,
  ConnectorExecutionAuthorizationService,
} from '../execution/authorization-service.js';
import type { ConnectorExecutionBroker } from '../execution/execution-broker.js';
import { mintOwnerReadPrincipal, OWNER_READS } from '../principal/owner-read-principals.js';

/** How many of an operation's newest revisions are tried for one an agent may run. */
const REVISIONS_TRIED = 5;

const { toolkit: GITHUB } = OWNER_READS['pull-request-states'];

/** One of the two reads this file runs. */
export type GithubRead = (typeof OWNER_READS)['pull-request-states']['operations'][number];

/** What the reads run through: the services the team picker's read uses. */
export interface OwnerGithubReadDeps {
  /** Prepares one read as the named agent, rechecking the owner, the account and the grant. */
  readonly authorization: Pick<ConnectorExecutionAuthorizationService, 'prepare'>;
  /** Runs one prepared read, with its usage record. */
  readonly broker: Pick<ConnectorExecutionBroker, 'execute'>;
  /** The connector database. */
  readonly db: Db;
}

/** How one read went: `no_access` sent nothing, so a grant given later is seen at once. */
type GithubReadOutcome =
  | { readonly kind: 'answered'; readonly data: unknown }
  | { readonly kind: 'failed' }
  | { readonly kind: 'no_access' };

/** The owner's GitHub reads for one look at a list. */
export interface OwnerGithubReads {
  /** The GitHub accounts connected here, oldest first; whose they are is checked on each read. */
  readonly accounts: readonly string[];
  /**
   * Run one read on one account, under the first agent that may.
   *
   * @param account - The connected account.
   * @param read - Which read.
   * @param args - Its arguments.
   */
  run(account: string, read: GithubRead, args: Record<string, unknown>): Promise<GithubReadOutcome>;
}

/**
 * The owner's GitHub reads, for one look at a list.
 *
 * @param deps - The authorization, broker and database.
 * @param owner - The owner the account-decision bar resolved.
 * @param agentIds - The agents whose access may be used, in the order to try them.
 * @param limits - `spend` counts one call to GitHub, and is false when none are left; `signal`
 *   ends every read.
 */
export function ownerGithubReads(
  deps: OwnerGithubReadDeps,
  owner: ConnectorOwnerAuthority,
  agentIds: readonly string[],
  limits: { spend(): boolean; signal: AbortSignal }
): OwnerGithubReads {
  const principal = mintOwnerReadPrincipal(owner, 'pull-request-states');
  const accounts = deps.db
    .select({ id: connections.id })
    .from(connections)
    .where(eq(connections.toolkit, GITHUB))
    .orderBy(asc(connections.createdAt), asc(connections.id))
    .all()
    .map((row) => row.id);

  /** The agent and revision that ran a read last, so the next one skips the search. */
  const found = new Map<string, { agentId: string; revisionId: string }>();

  const inputFor = (
    account: string,
    revisionId: string,
    agentId: string,
    args: Record<string, unknown>
  ) => ({
    capabilityId: 'connectors.execute_read' as const,
    target: ConnectorExecutionTargetSchema.parse({
      connectionId: account,
      operationRevisionId: revisionId,
      arguments: args,
    }),
    principal,
    requestedAgentId: agentId,
  });

  /** The first agent `prepare` lets run this read. */
  async function prepared(account: string, read: GithubRead, args: Record<string, unknown>) {
    const key = `${read}:${account}`;
    const known = found.get(key);
    const candidates = known
      ? [known]
      : grantedRevisions(deps.db, account, read).flatMap((revisionId) =>
          agentIds.map((agentId) => ({ agentId, revisionId }))
        );
    for (const { agentId, revisionId } of candidates) {
      const input = inputFor(account, revisionId, agentId, args);
      let authorized: AuthorizedConnectorExecution;
      try {
        authorized = await deps.authorization.prepare(input);
      } catch {
        continue; // This agent has no Read on this revision: try the next.
      }
      // Decided on the action alone: the spend gate waves every person's call through.
      if (isPaidOperation(authorized.operation)) continue;
      found.set(key, { agentId, revisionId });
      return { ...input, authorityBinding: authorized.authorityBinding };
    }
    return undefined;
  }

  return {
    accounts,
    async run(account, read, args) {
      const input = await prepared(account, read, args);
      if (!input || limits.signal.aborted || !limits.spend()) return { kind: 'no_access' };
      try {
        const { result } = await deps.broker.execute({
          ...input,
          surface: 'rest',
          signal: limits.signal,
        });
        if (result.status === 'success') return { kind: 'answered', data: result.data };
        // Access ended between the check and the send, so GitHub was never asked.
        const unsent =
          result.status === 'cancelled' ||
          (result.status === 'error' && result.code === 'AUTHORITY_CHANGED_BEFORE_DISPATCH');
        return { kind: unsent ? 'no_access' : 'failed' };
      } catch {
        return { kind: 'no_access' }; // Refused before anything was sent.
      }
    },
  };
}

/**
 * A read's newest revisions that someone holds a live grant on. Only a shortlist, so an account no
 * agent may read costs one query: `prepare` decides whose grant counts.
 */
function grantedRevisions(db: Db, account: string, read: GithubRead): string[] {
  return db
    .selectDistinct({
      id: connectorOperationRevisions.id,
      discoveredAt: connectorOperationRevisions.discoveredAt,
    })
    .from(connectorOperationRevisions)
    .innerJoin(
      connectionOperationGrants,
      eq(connectionOperationGrants.operationRevisionId, connectorOperationRevisions.id)
    )
    .where(
      and(
        eq(connectionOperationGrants.connectionId, account),
        isNull(connectionOperationGrants.revokedAt),
        eq(connectorOperationRevisions.toolkit, GITHUB),
        eq(connectorOperationRevisions.operationSlug, read),
        eq(connectorOperationRevisions.capabilityClassification, 'read')
      )
    )
    .orderBy(desc(connectorOperationRevisions.discoveredAt))
    .limit(REVISIONS_TRIED)
    .all()
    .map((row) => row.id);
}

/**
 * Asks Linear, right before a write, whether the issue or comment it changes, or any of the newest
 * issues in the team a new or moved issue goes to, is synced elsewhere: the check
 * `team-write-preflight.ts` is wired to at boot. {@link readSyncResult} asks the same about one issue
 * or one team outside any write, for a result to save (`sync-results-store.ts`).
 *
 * However much it asks about, it runs one checked read-only query (`execution/linear-query/`) as the
 * same agent, on the same connection, so it needs that agent's own Read access there. It goes to the
 * broker directly, not through a tool: nothing here marks the turn, asks a person, or hands the
 * answer to the model.
 * Its usage row is kept and says it is DorkOS's own check, as does the request a DorkOS account
 * sends, so no list shows it as the agent's call.
 * `sync-answers.ts` reads the answer, and everything but a clear one is "can't tell".
 *
 * Every id is the agent's own text. It only ever travels as a GraphQL variable.
 *
 * @module services/connectors/access/team-writes/sync-check
 */
import { checkLinearQuery } from '@dork-labs/connector-providers/linear-query-check';
import type { ConnectorExecutionTarget } from '@dorkos/shared/connector-schemas';
import { logger } from '../../../../lib/logger.js';
import type { ServerPrincipalProof } from '../../../core/connections-lease/index.js';
import type { ConnectorExecutionBroker } from '../../execution/execution-broker.js';
import type { LinearQueryAuthorization } from '../../execution/linear-query/linear-query-authorization.js';
import { capLinearQueryResult } from '../../execution/linear-query/linear-query-capability.js';
import { spendPreflightFor } from '../../spending/spend-gate.js';
import type { TeamWriteSyncCheck } from '../team-write-preflight.js';
import {
  safeCode,
  strictestSyncAnswer,
  syncAnswerOf,
  syncResultOf,
  unknownSyncResult,
  type SyncAnswer,
  type SyncQuestion,
  type SyncResult,
  type SyncSubject,
} from './sync-answers.js';

/** How long one check may take before the write asks instead. */
const SYNC_CHECK_TIMEOUT_MS = 10_000;

/** An issue's own part of a query. */
const ISSUE = 'issue(id: $id) { id identifier syncedWith { service } }';

/** A team's part: its newest issues, which Linear lists first. */
const TEAM = `team(id: $teamId) {
    id
    key
    issues(first: 20, orderBy: createdAt) { nodes { id syncedWith { service } } }
  }`;

/** The query for each set of things asked about, by {@link kindsOf}. Any other set is refused. */
const DOCUMENTS: ReadonlyMap<string, string> = new Map([
  ['issue', `query DorkOSIssueSync($id: String!) {\n  ${ISSUE}\n}`],
  [
    'comment',
    `query DorkOSCommentSync($id: String!) {
  comment(id: $id) {
    id
    syncedWith { service }
    externalThread { subType }
    issue { id syncedWith { service } }
  }
}`,
  ],
  ['team', `query DorkOSTeamSync($teamId: String!) {\n  ${TEAM}\n}`],
  [
    'issue+team',
    `query DorkOSMoveSync($id: String!, $teamId: String!) {\n  ${ISSUE}\n  ${TEAM}\n}`,
  ],
]);

/** The query for one issue's saved result: its team and its first linked things as well. */
const ISSUE_RESULT = `query DorkOSIssueResult($id: String!) {
  issue(id: $id) {
    id
    identifier
    syncedWith { service }
    team { id }
    attachments(first: 50) { nodes { sourceType url } }
  }
}`;

/** The kinds asked about, in order, as one name. */
const kindsOf = (asked: readonly SyncQuestion[]) => asked.map(({ kind }) => kind).join('+');

/** What a check runs through. */
export interface SyncCheckDeps {
  /** Checks the agent's Read access and prepares the query. */
  readonly authorization: Pick<LinearQueryAuthorization, 'prepare' | 'preparerFor'>;
  /** Sends the prepared query, re-checking the access. */
  readonly broker: Pick<ConnectorExecutionBroker, 'executeCheckedQuery'>;
  /** How long one check may take; {@link SYNC_CHECK_TIMEOUT_MS} unless a test says otherwise. */
  readonly timeoutMs?: number;
}

/** Whose access a check runs under. */
export interface SyncCheckCaller {
  /** The turn's verified principal. */
  readonly principal: ServerPrincipalProof;
  /** The connection the write goes to. */
  readonly connectionId: string;
}

/** One of the queries above, and how its answer reads. */
interface OwnQuery<T> {
  /** The document; none for a set of things no query covers. */
  readonly document: string | undefined;
  /** What it asks about; the ids travel as variables. */
  readonly asked: readonly SyncQuestion[];
  /** Reads the provider's answer. */
  readonly read: (data: unknown) => T;
  /** The answer when none could be read, for a code. */
  readonly failed: (code: string) => T;
}

/** Send one query and read its answer. Throws what the authorization or broker throws. */
async function ask<T>(
  deps: SyncCheckDeps,
  { principal, connectionId }: SyncCheckCaller,
  { document, asked, read, failed }: OwnQuery<T>,
  signal: AbortSignal
): Promise<T> {
  const variables = asked.map(({ kind, id }) => [kind === 'team' ? 'teamId' : 'id', id]);
  const query = document && checkLinearQuery(document, Object.fromEntries(variables));
  if (!query || !query.ok) return failed('QUERY_REFUSED');
  const call = { connectionId, checked: query.checked, ownCheck: true } as const;
  const prepared = deps.authorization.prepare(principal, call);
  // A check never spends money: a paid way to read can't tell.
  if (spendPreflightFor(prepared) !== undefined) return failed('PAID_READ');
  const { authorityBinding } = prepared;
  const { result } = await deps.broker.executeCheckedQuery(
    {
      capabilityId: 'connectors.execute_read',
      target: {
        connectionId,
        operationRevisionId: authorityBinding.approvalScope.operationRevisionId,
        arguments: {},
      } as ConnectorExecutionTarget,
      principal,
      authorityBinding,
      surface: 'dorkos-check',
      signal,
    },
    {
      preparer: deps.authorization.preparerFor(call),
      limitResult: capLinearQueryResult,
      // Nothing to note: the answer never reaches the turn, so the turn is not marked.
      onDispatch: () => {},
    }
  );
  if (result.status === 'success') return read(result.data);
  return failed(safeCode('code' in result ? result.code : undefined, 'NO_ANSWER'));
}

/**
 * Run one query as the calling agent. It never throws and always ends in time: a refusal, an error
 * or a late answer is the query's own `failed`, with a code.
 */
async function runOwnQuery<T>(
  deps: SyncCheckDeps,
  caller: SyncCheckCaller,
  query: OwnQuery<T>
): Promise<T> {
  const stop = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  // Raced, not only aborted: a provider that ignores the signal must not hold the write.
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => {
      resolve(query.failed('TIMED_OUT'));
      stop.abort();
    }, deps.timeoutMs ?? SYNC_CHECK_TIMEOUT_MS).unref();
  });
  const answer = ask(deps, caller, query, stop.signal).catch((error: unknown) =>
    query.failed(
      safeCode((error as { payload?: { code?: unknown } } | null)?.payload?.code, 'NOT_RUN')
    )
  );
  try {
    return await Promise.race([answer, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Ask Linear where some things are synced, as the calling agent, and answer for the strictest of
 * them. It never throws and always ends in time; anything but a clear answer is "can't tell", with
 * a code.
 *
 * @param deps - The query authorization and the broker.
 * @param caller - Whose access it runs under, and on which connection.
 * @param asked - An issue, a comment, a team, or an issue and then a team.
 */
function readSyncAnswer(
  deps: SyncCheckDeps,
  caller: SyncCheckCaller,
  asked: readonly SyncQuestion[]
): Promise<SyncAnswer> {
  return runOwnQuery<SyncAnswer>(deps, caller, {
    document: DOCUMENTS.get(kindsOf(asked)),
    asked,
    read: (data) => strictestSyncAnswer(asked.map((question) => syncAnswerOf(data, question))),
    failed: (code) => ({ state: 'cant-tell', code }),
  });
}

/**
 * Ask Linear about one issue, or one team's newest issues, for a result to save: where it is synced,
 * Linear's own ids, and whether a GitHub pull request is linked to the issue. It never throws and
 * always ends in time, like {@link readSyncAnswer}.
 *
 * @param deps - The query authorization and the broker.
 * @param caller - Whose access it runs under, and on which connection.
 * @param asked - The issue or the team, by Linear's own id, an issue's short name or a team's key.
 */
export function readSyncResult(
  deps: SyncCheckDeps,
  caller: SyncCheckCaller,
  asked: SyncSubject
): Promise<SyncResult> {
  return runOwnQuery<SyncResult>(deps, caller, {
    document: asked.kind === 'issue' ? ISSUE_RESULT : DOCUMENTS.get('team'),
    asked: [asked],
    read: (data) => syncResultOf(data, asked),
    failed: unknownSyncResult,
  });
}

/**
 * The check a write's preflight is wired to: `true` when synced, `false` when not, `undefined`
 * when it can't tell. The log gets the code, never the id or anything Linear said.
 *
 * @param deps - The query authorization and the broker.
 */
export function linearSyncCheck(deps: SyncCheckDeps): TeamWriteSyncCheck {
  return async ({ principal, connectionId, asked }) => {
    const answer = await readSyncAnswer(deps, { principal, connectionId }, asked);
    if (answer.state !== 'cant-tell') return answer.state === 'synced';
    logger.info('[connectors] could not tell whether a write’s target is synced; asking as usual', {
      connectionId,
      kinds: kindsOf(asked),
      code: answer.code,
    });
    return undefined;
  };
}

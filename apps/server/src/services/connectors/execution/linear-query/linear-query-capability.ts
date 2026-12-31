/**
 * One read-only Linear GraphQL query through an agent's Linear Read grant (DOR-5645): the read
 * `/flow` needs that Linear's typed actions can't express (saved-view order, the relation graph,
 * "changed since").
 *
 * A surface-less capability: no MCP tool, no CLI verb, refused on `/api/capabilities/:id/invoke`.
 * Only the agent-shell read door (`agent-shell-capabilities.ts`) calls it, with the calling chat's
 * own runtime principal and the `cli` connector surface; `linear-query-seam.ts` fails any other
 * module that names it. In order, each call:
 *
 * 1. checks the document against the shared read-only rules (`linear-query-check`): a refusal
 *    names its rule, sends nothing and marks nothing;
 * 2. authorizes it as a read on that connection (`linear-query-authorization.ts`);
 * 3. runs it through the broker with a 30-second limit, re-checking every attempt;
 * 4. refuses an answer over 1 MB with none of it returned;
 * 5. marks the turn with the connection's own source once the provider was called, and writes
 *    one audit row: the operation's name, the document's hash, how it came out, and the rule or
 *    code that refused it. Never the document or its variables.
 *
 * @module services/connectors/execution/linear-query/linear-query-capability
 */
import { z } from 'zod';
import {
  checkLinearQuery,
  type CheckedLinearQuery,
} from '@dork-labs/connector-providers/linear-query-check';
import {
  ConnectionIdSchema,
  ConnectorExecutionResponseSchema,
  type ConnectorExecutionResponse,
  type ConnectorExecutionTarget,
  type ConnectorProviderExecuteResult,
} from '@dorkos/shared/connector-schemas';
import type { AuditOutcome } from '@dorkos/shared/audit-schemas';
import type {
  CapabilityDefinition,
  CapabilityDeps,
} from '../../../core/capabilities/capability-definition.js';
import type {
  CapabilityHandlerContext,
  CapabilityInvocationContext,
} from '../../../core/capabilities/index.js';
import type { ServerPrincipalProof } from '../../../core/connections-lease/index.js';
import type { RecordAuditInput } from '../../../record/audit/audit-trail.js';
import { refusal } from '../live-checks/execution-row.js';
import type { ConnectorExecutionBroker } from '../execution-broker.js';
import type { LinearQueryAuthorization } from './linear-query-authorization.js';
import { LINEAR_QUERY_BINDING_ID } from './linear-query-authorization.js';
import {
  LINEAR_QUERY_TIMED_OUT_SENTENCE,
  linearQueryRefused,
  linearQueryTooLarge,
} from './linear-query-refusals.js';

/** The capability's id. Only the agent-shell read door calls it. */
export const LINEAR_QUERY_CAPABILITY_ID = LINEAR_QUERY_BINDING_ID;

/** How long one query may take, start to finish. Linear and the hosted service use the same. */
const LINEAR_QUERY_TIMEOUT_MS = 30_000;

/** The largest answer, as JSON, that reaches the turn. */
const LINEAR_QUERY_MAX_RESPONSE_BYTES = 1_048_576;

/**
 * Writes the one audit row for a call, as the calling agent (startup wires it to the audit trail,
 * `startup/steps/capability-wiring/linear-query-audit.ts`).
 */
export type LinearQueryAuditPort = (
  caller: Pick<CapabilityHandlerContext, 'identity' | 'sessionId'>,
  row: RecordAuditInput
) => void;

/** What the connector domain hands the capability: how it marks the caller's turn. */
export interface LinearQueryPorts {
  /** Mark the caller's turn as holding this connection's text (DOR-3969, DOR-4794). */
  markRead(context: CapabilityHandlerContext, connectionId: string): void;
}

/** What the capability needs: the query authorization, the broker and the audit writer. */
interface LinearQueryCapabilityDeps {
  /** Live authorization for one checked query. */
  readonly authorization: LinearQueryAuthorization;
  /** The connector broker, re-checking through the query's own preparer. */
  readonly broker: ConnectorExecutionBroker;
  /** Writes the call's one audit row. */
  readonly audit: LinearQueryAuditPort;
}

/** The capability's input: one connection and one query. */
export const LinearQueryInputSchema = z
  .object({
    connectionId: ConnectionIdSchema,
    linearQuery: z
      .object({
        // The check holds the real cap (4 KB) and names it on its refusal; this only keeps a
        // body far past it from being parsed at all.
        document: z.string().min(1).max(65_536),
        variables: z.record(z.string(), z.unknown()).optional(),
      })
      .strict(),
  })
  .strict();

type LinearQueryInput = z.infer<typeof LinearQueryInputSchema>;

/** What one call's audit row holds. Never the document or the variables. */
interface QueryAuditFacts {
  readonly connectionId: string;
  readonly checked?: CheckedLinearQuery;
  readonly outcome: AuditOutcome;
  /** The refusing rule's name, or the code a refusal or error carried. */
  readonly reason?: string;
  /** The broker's logical operation, which the usage rows carry too: how a reader joins them. */
  readonly logicalOperationId?: string;
}

const SUMMARY: Record<AuditOutcome, string> = {
  ok: 'Ran a read-only Linear query',
  refused: 'Refused a Linear query',
  failed: 'A read-only Linear query failed',
};

/** Write the one audit row for a call, as the calling agent, on the shell's surface. */
function recordQuery(
  deps: CapabilityDeps,
  context: CapabilityInvocationContext | CapabilityHandlerContext,
  facts: QueryAuditFacts
): void {
  deps.connectorExecutionDeps?.linearQuery?.audit(context, {
    action: 'connectors.linear_query',
    operation: 'access',
    target: { type: 'connection', id: facts.connectionId },
    outcome: facts.outcome,
    change: [
      // Beside the read it ran as (`connectors.execute_read`), what kind of read it was.
      { field: 'kind', after: 'checked-query' },
      { field: 'operationName', after: facts.checked?.operationName ?? 'anonymous' },
      ...(facts.checked ? [{ field: 'documentHash', after: facts.checked.documentHash }] : []),
      ...(facts.logicalOperationId
        ? [{ field: 'logicalOperationId', after: facts.logicalOperationId }]
        : []),
    ],
    ...(facts.reason ? { reason: facts.reason } : {}),
    summary: SUMMARY[facts.outcome],
    source: {
      surface: 'flow-cli',
      ...(context.sessionId ? { sessionId: context.sessionId } : {}),
    },
  });
}

/** The code a thrown refusal carries, for the audit row. */
function refusalCode(error: unknown): string {
  const payload = (error as { payload?: { rule?: unknown; code?: unknown } } | null)?.payload;
  if (typeof payload?.rule === 'string') return payload.rule;
  if (typeof payload?.code === 'string') return payload.code;
  return 'INTERNAL_ERROR';
}

function requireDeps(deps: CapabilityDeps): LinearQueryCapabilityDeps {
  const execution = deps.connectorExecutionDeps;
  if (!execution?.linearQuery) {
    throw refusal({
      code: 'TEMPORARILY_UNAVAILABLE',
      error: 'Connected apps are not running on this DorkOS.',
    });
  }
  return { ...execution.linearQuery, broker: execution.broker };
}

/** Only the shell's read door: a runtime principal on the `cli` surface, audited as `flow-cli`. */
function shellPrincipal(context: CapabilityInvocationContext | CapabilityHandlerContext) {
  const principal: ServerPrincipalProof | undefined = context.serverPrincipal;
  if (
    !principal ||
    principal.claims.kind !== 'runtime' ||
    context.connectorSurface !== 'cli' ||
    context.auditSurface !== 'flow-cli'
  ) {
    throw refusal({
      code: 'CONNECTOR_CALLER_UNSUPPORTED',
      error: 'A Linear query runs only from a command in a DorkOS chat’s own shell.',
    });
  }
  return principal;
}

/** The checked query, or the refusal naming the rule it broke. */
function checkedQuery(input: LinearQueryInput): CheckedLinearQuery {
  const check = checkLinearQuery(input.linearQuery.document, input.linearQuery.variables ?? {});
  if (!check.ok) throw linearQueryRefused(check.rule);
  return check.checked;
}

/**
 * An answer over the cap becomes an error before it is recorded or returned: no part of it
 * reaches the caller, and the usage row says so.
 *
 * @param result - The provider's answer.
 */
export function capLinearQueryResult(
  result: ConnectorProviderExecuteResult
): ConnectorProviderExecuteResult {
  if (result.status !== 'success') return result;
  const bytes = Buffer.byteLength(JSON.stringify(result.data ?? null), 'utf8');
  if (bytes <= LINEAR_QUERY_MAX_RESPONSE_BYTES) return result;
  return {
    status: 'error',
    code: 'LINEAR_QUERY_TOO_LARGE',
    message: 'Linear’s answer was over the size limit.',
    retryable: false,
  };
}

/**
 * The query capability's definition. Surface-less: the agent-shell read door is its only caller.
 * The connector domain registers it (`execution-capabilities.ts`), handing in how it marks a turn.
 *
 * @param ports - How the capability marks the caller's turn.
 */
export function linearQueryCapabilitySpec(
  ports: LinearQueryPorts
): CapabilityDefinition<typeof LinearQueryInputSchema, typeof ConnectorExecutionResponseSchema> {
  return {
    id: LINEAR_QUERY_CAPABILITY_ID,
    title: 'Run a read-only Linear query',
    description:
      'Run one read-only Linear GraphQL query on a Linear account this agent holds Read on. ' +
      'Only a command in a DorkOS chat’s own shell reaches it, through the shell read door.',
    tier: 'observe',
    area: null,
    areaNote: 'connected accounts have their own grant model',
    input: LinearQueryInputSchema,
    output: ConnectorExecutionResponseSchema,
    surfaces: {},
    preflight: async (deps, input, context) => {
      let checked: CheckedLinearQuery | undefined;
      try {
        const { authorization } = requireDeps(deps);
        const principal = shellPrincipal(context);
        checked = checkedQuery(input);
        const authorized = authorization.prepare(principal, {
          connectionId: input.connectionId,
          checked,
        });
        return authorization.preflightResult(authorized);
      } catch (error) {
        // A call refused before it runs writes its one row here; one that runs writes it in invoke.
        recordQuery(deps, context, {
          connectionId: input.connectionId,
          ...(checked ? { checked } : {}),
          outcome: 'refused',
          reason: refusalCode(error),
        });
        throw error;
      }
    },
    invoke: async (deps, input, context) => {
      if (!context.preflight) {
        throw new Error(`${LINEAR_QUERY_CAPABILITY_ID} ran without registry preflight.`);
      }
      const { authorization, broker } = requireDeps(deps);
      // The connection and revision the preflight verified, never the input's.
      const scope = context.preflight.authorityBinding.approvalScope;
      const connectionId = scope.connectionId;
      const checked = checkedQuery(input);
      const timeout = AbortSignal.timeout(LINEAR_QUERY_TIMEOUT_MS);
      const signal = context.signal ? AbortSignal.any([context.signal, timeout]) : timeout;
      // Set once the provider's last re-check passed: the query was about to reach Linear.
      let dispatched = false;
      let ran = false;
      let logicalOperationId: string | undefined;
      let audit: Omit<QueryAuditFacts, 'connectionId' | 'checked' | 'logicalOperationId'> = {
        outcome: 'failed',
        reason: 'INTERNAL_ERROR',
      };
      try {
        const response: ConnectorExecutionResponse = await broker.executeCheckedQuery(
          {
            // A read's checks and no approval binding: the query is classed read for the turn.
            capabilityId: 'connectors.execute_read',
            target: {
              connectionId,
              operationRevisionId: scope.operationRevisionId,
              arguments: {},
            } as ConnectorExecutionTarget,
            principal: shellPrincipal(context),
            authorityBinding: context.preflight.authorityBinding,
            surface: 'cli',
            signal,
          },
          {
            preparer: authorization.preparerFor({ connectionId, checked }),
            limitResult: capLinearQueryResult,
            onDispatch: () => {
              dispatched = true;
            },
          }
        );
        logicalOperationId = response.logicalOperationId;
        const { result } = response;
        if (result.status === 'success') {
          ran = true;
          audit = { outcome: 'ok' };
          return response;
        }
        const code = 'code' in result ? result.code : result.status;
        // Refused before anything reached Linear (access changed, cancelled, not linked) vs. failed after.
        audit = { outcome: dispatched ? 'failed' : 'refused', reason: code };
        if (code === 'LINEAR_QUERY_TOO_LARGE') throw linearQueryTooLarge();
        if (timeout.aborted) {
          audit = { outcome: dispatched ? 'failed' : 'refused', reason: 'LINEAR_QUERY_TIMED_OUT' };
          throw refusal({
            code: 'LINEAR_QUERY_TIMED_OUT',
            error: LINEAR_QUERY_TIMED_OUT_SENTENCE,
          });
        }
        return response;
      } catch (error) {
        if (audit.reason === 'INTERNAL_ERROR') {
          audit = { outcome: dispatched ? 'failed' : 'refused', reason: refusalCode(error) };
        }
        throw error;
      } finally {
        // Once the query reached Linear the turn holds Linear's text, whatever came back (DOR-3969);
        // the mark names the account (DOR-4794). A success marks even from a provider that never
        // reported its last re-check. Refused before anything was sent: nothing read, no mark.
        if (dispatched || ran) ports.markRead(context, connectionId);
        recordQuery(deps, context, {
          connectionId,
          checked,
          ...audit,
          ...(logicalOperationId ? { logicalOperationId } : {}),
        });
      }
    },
  };
}

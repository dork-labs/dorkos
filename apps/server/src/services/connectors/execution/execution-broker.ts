/** DorkOS-owned connector dispatch, retry, and append-only usage evidence. */
import { ulid } from 'ulidx';
import {
  CONNECTOR_SIGN_IN_ENDED_CODES,
  type ConnectorSignInEndedCode,
} from '@dorkos/shared/connector-provider';
import type {
  ConnectionId,
  ConnectorExecutionResponse,
  ConnectorExecutionTarget,
  ConnectorProviderExecuteResult,
} from '@dorkos/shared/connector-schemas';
import { CapabilityToolError } from '../../core/capabilities/mcp-envelope.js';
import type { GrantedApproval } from '../../core/capabilities/tier-enforcement.js';
import {
  isCapabilityAuthorityBinding,
  type CapabilityAuthorityBindingProof,
} from '../principal/capability-authority-binding.js';
import type { ServerPrincipalProof } from '../../core/connections-lease/index.js';
import type { ConnectorRuntimeExecutionCapabilityId } from '../runtime-capability-scope.js';
import type {
  AuthorizedConnectorExecution,
  ConnectorExecutionAuthorizationService,
  ConnectorExecutionPreparer,
} from './authorization-service.js';
import { ConnectorUsageStore, type ConnectorUsageOutcome } from './usage-store.js';
import type { ManagedConnectorExecutionContextBindingPort } from './managed-execution-context.js';
import type { ManagedConnectorTurnMark } from '@dorkos/shared/connector-managed-schemas';
import { liveTurnMarks } from './managed-turn-marks.js';
import {
  isCheckedQueryPreparer,
  isOwnCheckPreparer,
  type CheckedQueryPreparer,
} from './linear-query/linear-query-authorization.js';
import { ownerReadCovers } from '../principal/owner-read-principals.js';
import { releaseSpend, reserveSpend } from '../spending/spend-gate.js';

/** One fully parsed invocation reaching the execution broker after tier enforcement. */
export interface ConnectorBrokerExecutionInput {
  /** Exact classification capability invoked. */
  readonly capabilityId: ConnectorRuntimeExecutionCapabilityId;
  /** Public target after capability schema parsing. */
  readonly target: ConnectorExecutionTarget;
  /** Authenticated caller retained for every live recheck. */
  readonly principal: ServerPrincipalProof;
  /** Authenticated preflight proof established before the approval gate. */
  readonly authorityBinding: CapabilityAuthorityBindingProof;
  /** Approval consumed by the tier gate for a destructive operation. */
  readonly approval?: GrantedApproval;
  /** Named agent selected by an authorized program/operator surface. */
  readonly requestedAgentId?: string;
  /** Usage entry surface. `dorkos-check` is only for a checked query DorkOS asks for itself. */
  readonly surface: 'mcp' | 'rest' | 'cli' | 'event' | 'dorkos-check';
  /** Cancels this logical call and all of its attempts. */
  readonly signal: AbortSignal;
}

/**
 * What only a checked Linear query adds to a broker call (DOR-5645, Security's condition): its own
 * preparer, which only the query authorization mints, and the limit on its answer.
 */
export interface CheckedQueryBrokerCall {
  /** Every live re-check runs through it: the same account checks, for the query's own target. */
  readonly preparer: CheckedQueryPreparer;
  /**
   * Judges the provider's answer before it is recorded or returned, so an answer over the size cap
   * is an error on the usage row and no data leaves the broker.
   */
  readonly limitResult: (result: ConnectorProviderExecuteResult) => ConnectorProviderExecuteResult;
  /** Called each time the provider's last re-check passes: the query is about to reach Linear. */
  readonly onDispatch: () => void;
}

/** Records that the service refused an action because an account's sign-in ended. */
export interface ConnectorSignInEndedPort {
  /** Mark the account signed out with the status the service reported. */
  markSignInEnded(connectionId: ConnectionId, status: 'expired' | 'revoked'): boolean;
}

/** Live server-principal check performed before every provider attempt. */
export interface ConnectorExecutionPrincipalRevalidationPort {
  /** Return whether this exact authenticated principal still holds its server authority. */
  revalidate(principal: ServerPrincipalProof): boolean | Promise<boolean>;
}

function safePublicResult(
  result: ConnectorProviderExecuteResult
): ConnectorExecutionResponse['result'] {
  switch (result.status) {
    case 'success':
      return { status: result.status, data: result.data };
    case 'error':
      return { status: result.status, code: result.code, message: result.message };
    case 'cancelled':
      return { status: result.status, code: result.code, message: result.message };
    case 'outcome_unknown':
      return { status: result.status, code: result.code, message: result.message };
    case 'unsupported':
      return result;
  }
}

function signInEndedStatus(
  result: ConnectorProviderExecuteResult
): 'expired' | 'revoked' | undefined {
  if (result.status !== 'error' || !Object.hasOwn(CONNECTOR_SIGN_IN_ENDED_CODES, result.code)) {
    return undefined;
  }
  return CONNECTOR_SIGN_IN_ENDED_CODES[result.code as ConnectorSignInEndedCode];
}

function receiptOutcome(result: ConnectorProviderExecuteResult): ConnectorUsageOutcome {
  return result.status;
}

function safeThrownProviderResult(): ConnectorProviderExecuteResult {
  return {
    status: 'outcome_unknown',
    code: 'PROVIDER_TRANSPORT_OUTCOME_UNKNOWN',
    message: 'The service did not confirm whether the operation completed.',
  };
}

function notPreflighted(): CapabilityToolError {
  return new CapabilityToolError({
    error:
      'DorkOS couldn’t confirm this action was checked before it ran, so it didn’t run. Try again.',
    code: 'CONNECTOR_PREFLIGHT_REQUIRED',
  });
}

/** A person's principal runs only the operations it was minted for; any other caller's own checks hold. */
function coversOperation(
  { principal }: Pick<ConnectorBrokerExecutionInput, 'principal'>,
  { operation }: Pick<AuthorizedConnectorExecution, 'operation'>
): boolean {
  return principal.claims.kind !== 'operator' || ownerReadCovers(principal, operation);
}

/** Execute connector operations only after live authority and immutable intent. */
export class ConnectorExecutionBroker {
  /** Construct the broker over live authorization and append-only usage storage. */
  constructor(
    private readonly authorization: ConnectorExecutionAuthorizationService,
    private readonly usage: ConnectorUsageStore,
    private readonly principalRevalidation: ConnectorExecutionPrincipalRevalidationPort,
    private readonly now: () => Date = () => new Date(),
    private readonly managedExecutionContext?: ManagedConnectorExecutionContextBindingPort,
    private readonly signIns?: ConnectorSignInEndedPort,
    private readonly turnMarks: (sessionId?: string) => ManagedConnectorTurnMark[] = liveTurnMarks
  ) {}

  /** Dispatch one logical operation with at most one explicitly safe retry. */
  async execute(input: ConnectorBrokerExecutionInput): Promise<ConnectorExecutionResponse> {
    return this.run(input, this.authorization);
  }

  /**
   * Dispatch one checked Linear query (DOR-5645): the same dispatch, re-checked through the
   * query's own preparer. Only the query capability and the sync check before a team write call
   * this (`linear-query-seam.ts`), and a preparer the query authorization did not mint is refused
   * before anything runs.
   *
   * @param input - The parsed invocation, after tier enforcement, classed as a read.
   * @param call - The query's preparer and the limit on its answer.
   */
  async executeCheckedQuery(
    input: ConnectorBrokerExecutionInput,
    call: CheckedQueryBrokerCall
  ): Promise<ConnectorExecutionResponse> {
    if (!isCheckedQueryPreparer(call.preparer)) throw notPreflighted();
    return this.run(input, call.preparer, call);
  }

  private async run(
    input: ConnectorBrokerExecutionInput,
    preparer: ConnectorExecutionPreparer,
    checkedQuery?: Pick<CheckedQueryBrokerCall, 'limitResult' | 'onDispatch'>
  ): Promise<ConnectorExecutionResponse> {
    if (!isCapabilityAuthorityBinding(input.authorityBinding)) throw notPreflighted();
    // DorkOS's own label and its own preparer come only together, so neither can be borrowed.
    if ((input.surface === 'dorkos-check') !== isOwnCheckPreparer(preparer)) throw notPreflighted();
    // A person's own call only reads, and only what its principal names (`OWNER_READS`): never a change.
    if (
      input.principal.claims.kind === 'operator' &&
      input.capabilityId !== 'connectors.execute_read'
    ) {
      throw new CapabilityToolError({
        error: 'Only an agent can change things in a connected app.',
        code: 'CONNECTOR_CALLER_UNSUPPORTED',
      });
    }
    const logicalOperationId = ulid();
    const upstreamIdempotencyKey = `dorkos:${logicalOperationId}`;
    let attemptCount = 0;
    const expectedDigest = input.authorityBinding.approvalScope.digest;
    let lastResult: ConnectorProviderExecuteResult | undefined;
    let reservation: string | undefined;

    while (attemptCount < 2) {
      if (!(await this.principalRevalidation.revalidate(input.principal))) {
        if (lastResult) {
          return { logicalOperationId, attemptCount, result: safePublicResult(lastResult) };
        }
        throw new CapabilityToolError({
          error:
            'Who is running this action changed before it was sent, so it didn’t run. Try again.',
          code: 'CONNECTOR_PRINCIPAL_CHANGED',
        });
      }
      let authorized: AuthorizedConnectorExecution;
      try {
        authorized = await preparer.prepare({
          capabilityId: input.capabilityId,
          target: input.target,
          principal: input.principal,
          ...(input.requestedAgentId ? { requestedAgentId: input.requestedAgentId } : {}),
        });
      } catch (error) {
        if (lastResult) {
          return { logicalOperationId, attemptCount, result: safePublicResult(lastResult) };
        }
        throw error;
      }
      if (authorized.authorityBinding.approvalScope.digest !== expectedDigest) {
        throw new CapabilityToolError({
          error: 'Access changed before the operation was sent.',
          code: 'CONNECTOR_AUTHORITY_CHANGED',
        });
      }
      if (!coversOperation(input, authorized)) {
        throw new CapabilityToolError({
          error: 'DorkOS can’t run this action for a person.',
          code: 'CONNECTOR_CALLER_UNSUPPORTED',
        });
      }
      this.assertApprovalBinding(input.capabilityId, input.approval, expectedDigest);
      // A paid run's price is reserved against the monthly limit here, in one
      // synchronous step with nothing between the check and the count
      // (DOR-4204 PR 2, Security Must 3). A retry runs on the same reservation.
      if (attemptCount === 0) {
        reservation = reserveSpend(authorized, logicalOperationId, input.approval, this.now());
      }
      attemptCount += 1;
      const attemptId = ulid();
      const startedAt = this.now().toISOString();
      this.usage.recordIntent({
        attemptId,
        logicalOperationId,
        attemptIndex: attemptCount,
        surface: input.surface,
        actorKind: authorized.actorKind,
        actorId: authorized.actorId,
        owner: authorized.owner,
        agentId: authorized.agentId,
        ...(authorized.sessionId ? { sessionId: authorized.sessionId } : {}),
        connectionId: input.target.connectionId,
        providerInstanceId: authorized.operation.providerInstanceId,
        providerType: authorized.provider.type,
        payer: authorized.payer,
        operationRevisionId: authorized.operation.id,
        startedAt,
        ...(authorized.argumentsHash ? { argumentsHash: authorized.argumentsHash } : {}),
      });

      const dispatched = await this.dispatchAttempt(
        authorized,
        { input, preparer, onDispatch: checkedQuery?.onDispatch },
        expectedDigest,
        logicalOperationId,
        attemptId,
        attemptCount,
        upstreamIdempotencyKey,
        input.signal
      );
      const result = checkedQuery ? checkedQuery.limitResult(dispatched) : dispatched;
      lastResult = result;
      // Nothing reached the provider: the reserved price goes back.
      if (attemptCount === 1 && 'code' in result && result.code === 'CANCELLED_BEFORE_DISPATCH') {
        releaseSpend(reservation);
      }
      this.recordSignInEnded(input.target.connectionId, result);
      const recordedAt = this.now().toISOString();
      this.usage.appendTerminal({
        attemptId,
        logicalOperationId,
        owner: authorized.owner,
        providerInstanceId: authorized.operation.providerInstanceId,
        operationRevisionId: authorized.operation.id,
        outcome: receiptOutcome(result),
        ...('providerLogId' in result && result.providerLogId
          ? { providerLogId: result.providerLogId }
          : {}),
        ...('code' in result ? { errorCode: result.code } : {}),
        completedAt: recordedAt,
        recordedAt,
        provenance: 'broker',
      });

      if (!this.mayRetry(authorized, result, attemptCount, input.signal)) {
        return { logicalOperationId, attemptCount, result: safePublicResult(result) };
      }
    }

    throw new Error('Connector execution broker exceeded its two-attempt invariant.');
  }

  /**
   * When the service refused the action because the account's sign-in ended,
   * record that on the connection now, so agents stop being offered it and the
   * owner sees it needs signing in again. Recording never changes the answer.
   */
  private recordSignInEnded(connectionId: ConnectionId, result: ConnectorProviderExecuteResult) {
    const status = signInEndedStatus(result);
    if (!status || !this.signIns) return;
    try {
      this.signIns.markSignInEnded(connectionId, status);
    } catch {
      // The store may be unavailable; the next sign-in refresh records it.
    }
  }

  /**
   * A destructive action runs only on a person's approval of this exact
   * authority, on a cancel window this exact authority waited out
   * (`destructive-hold.ts`), or on a person's yes for one agent's Linear
   * archives (DOR-5645). Each is bound to the digest it was given for, so none
   * can be spent on another action or account.
   */
  private assertApprovalBinding(
    capabilityId: ConnectorRuntimeExecutionCapabilityId,
    approval: GrantedApproval | undefined,
    digest: string
  ): void {
    if (capabilityId !== 'connectors.execute_destructive') return;
    const bound =
      approval !== undefined &&
      (approval.via === 'approval' || approval.via === 'hold' || approval.via === 'allowance') &&
      approval.authorityBindingDigest === digest;
    if (!bound) {
      throw new CapabilityToolError({
        error:
          'This is a high-risk action, so the person must approve this exact action before it runs.',
        code: 'CONNECTOR_APPROVAL_BINDING_MISMATCH',
      });
    }
  }

  private async dispatchAttempt(
    authorized: AuthorizedConnectorExecution,
    call: {
      input: ConnectorBrokerExecutionInput;
      preparer: ConnectorExecutionPreparer;
      onDispatch?: (() => void) | undefined;
    },
    expectedDigest: string,
    logicalOperationId: string,
    attemptId: string,
    attemptIndex: number,
    upstreamIdempotencyKey: string,
    signal: AbortSignal
  ): Promise<ConnectorProviderExecuteResult> {
    if (signal.aborted) {
      return {
        status: 'cancelled',
        code: 'CANCELLED_BEFORE_DISPATCH',
        message: 'The operation was cancelled before it was sent.',
      };
    }
    try {
      const command = {
        externalAccountRef: authorized.externalAccountRef,
        operation: authorized.operation,
        arguments: authorized.arguments,
        logicalOperationId,
        attemptId,
        ...(authorized.operation.retryPolicy === 'provider_idempotency_key'
          ? { upstreamIdempotencyKey }
          : {}),
        signal,
        authorizeDispatch: async () => {
          const allowed = await this.revalidateFinalDispatch(call, expectedDigest, signal);
          if (allowed) call.onDispatch?.();
          return allowed;
        },
      };
      if (authorized.payer === 'dorkos_managed') {
        if (
          !this.managedExecutionContext ||
          authorized.managedGrantScopeVersion === undefined ||
          !authorized.managedHostedRevisionId
        ) {
          return {
            status: 'error',
            code: 'MANAGED_EXECUTION_CONTEXT_UNAVAILABLE',
            // Not retryable, so it never tells the agent to try again soon.
            message:
              'Access to this account through the person’s DorkOS account isn’t ready, so the action didn’t run. Tell the person: they can check it on the Connections page in the DorkOS app.',
            retryable: false,
          };
        }
        const marks = this.turnMarks(authorized.sessionId);
        this.managedExecutionContext.bind(command, {
          agentId: authorized.agentId,
          attemptIndex,
          grantScopeVersion: authorized.managedGrantScopeVersion,
          grantSubject: authorized.managedGrantSubject ?? 'agent',
          hostedRevisionId: authorized.managedHostedRevisionId,
          ...(authorized.managedCheckedQuery
            ? { checkedQuery: authorized.managedCheckedQuery }
            : {}),
          attribution: {
            surface: call.input.surface,
            actorKind: authorized.actorKind,
            actorId: authorized.actorId,
            ...(authorized.sessionId ? { sessionId: authorized.sessionId } : {}),
            ...(marks.length > 0 ? { marks } : {}),
          },
        });
      }
      return await authorized.provider.execute(command);
    } catch {
      return safeThrownProviderResult();
    }
  }

  private async revalidateFinalDispatch(
    {
      input,
      preparer,
    }: { input: ConnectorBrokerExecutionInput; preparer: ConnectorExecutionPreparer },
    expectedDigest: string,
    signal: AbortSignal
  ): Promise<boolean> {
    if (signal.aborted || !(await this.principalRevalidation.revalidate(input.principal))) {
      return false;
    }
    try {
      const current = await preparer.prepare({
        capabilityId: input.capabilityId,
        target: input.target,
        principal: input.principal,
        ...(input.requestedAgentId ? { requestedAgentId: input.requestedAgentId } : {}),
      });
      if (signal.aborted || !(await this.principalRevalidation.revalidate(input.principal))) {
        return false;
      }
      const finalCurrent = preparer.recheckPreparedSynchronously(
        {
          capabilityId: input.capabilityId,
          target: input.target,
          principal: input.principal,
          ...(input.requestedAgentId ? { requestedAgentId: input.requestedAgentId } : {}),
        },
        current
      );
      if (finalCurrent.authorityBinding.approvalScope.digest !== expectedDigest) return false;
      if (!coversOperation(input, finalCurrent)) return false;
      this.assertApprovalBinding(input.capabilityId, input.approval, expectedDigest);
      return true;
    } catch {
      return false;
    }
  }

  private mayRetry(
    authorized: AuthorizedConnectorExecution,
    result: ConnectorProviderExecuteResult,
    attemptCount: number,
    signal: AbortSignal
  ): boolean {
    return (
      attemptCount === 1 &&
      !signal.aborted &&
      authorized.operation.retryPolicy === 'provider_idempotency_key' &&
      result.status === 'error' &&
      result.retryable
    );
  }
}

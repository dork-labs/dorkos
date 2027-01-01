/**
 * Local ConnectorProvider adapter for the DorkOS hosted managed service.
 *
 * @module services/connectors/providers/managed/managed-cloud
 */
import { randomUUID } from 'node:crypto';
import {
  ManagedConnectorCloudError,
  ManagedConnectorLinkRequiredError,
} from '../../../core/auth/cloud-link-client.js';
import { logger } from '../../../../lib/logger.js';
import type { ManagedExecutionRequest } from '../../../core/auth/cloud-link/managed-execution-request.js';
import type { ManagedConnectorExecutionContext } from '../../execution/managed-execution-context.js';
import { checkedQueryRequest } from './managed-checked-query.js';
import {
  awaitReceipt,
  isReceiptOf,
  isRepeatableRead,
  outcomeUnknown,
  readFailed,
  readRefused,
  resultOfReceipt,
  settleRead,
  type ManagedAttemptIds,
} from './managed-execution-outcome.js';
import type {
  ConnectorEventCapability,
  ConnectorEventPageRequest,
} from '@dorkos/shared/connector-events';
import type { ManagedConnectorEventDefinitionPage } from '@dorkos/shared/connector-event-schemas';
import {
  ConnectStartRefusedError,
  type ConnectorCapabilities,
  type ConnectorExternalAccountRef,
  type ConnectorProvider,
  type ConnectorProviderInstanceId,
  type ConnectorToolkit,
  type ConnectPoll,
  type ConnectStart,
  type ProviderConnectedAccount,
} from '@dorkos/shared/connector-provider';
import type {
  ManagedConnectorAccount,
  ManagedConnectorAccountListRequest,
  ManagedConnectorAccountListResponse,
  ManagedConnectorAuthenticationCreateRequest,
  ManagedConnectorAuthenticationState,
  ManagedConnectorCatalogPage,
  ManagedConnectorCatalogRequest,
  ManagedConnectorOperationPageRequest,
  ManagedConnectorOperationPageResponse,
  ManagedConnectorToolkitVersionRequest,
  ManagedConnectorToolkitVersionResponse,
} from '@dorkos/shared/connector-managed-discovery-schemas';
import {
  MANAGED_CONNECTOR_ERROR_CODES,
  ManagedConnectorExecutionRequestSchema,
  type ManagedConnectorExecutionReceiptStatus,
  type ManagedConnectorExecutionResponse,
} from '@dorkos/shared/connector-managed-schemas';
import type {
  ConnectorCatalogPageRequest,
  ConnectorOperationPageRequest,
  ConnectorProviderExecuteCommand,
  ConnectorProviderExecuteResult,
} from '@dorkos/shared/connector-schemas';

/** Provider type registered for the DorkOS hosted managed service. */
export const MANAGED_CLOUD_PROVIDER_TYPE = 'dorkos-managed';

/** Exact CloudLinkManager surface consumed by the managed provider adapter. */
export interface ManagedConnectorCloudPort {
  listManagedConnectorCatalog(
    request: ManagedConnectorCatalogRequest,
    signal: AbortSignal
  ): Promise<ManagedConnectorCatalogPage>;
  resolveManagedConnectorToolkitVersion(
    request: ManagedConnectorToolkitVersionRequest,
    signal: AbortSignal
  ): Promise<ManagedConnectorToolkitVersionResponse>;
  listManagedConnectorOperationSchemas(
    request: ManagedConnectorOperationPageRequest,
    signal: AbortSignal
  ): Promise<ManagedConnectorOperationPageResponse>;
  listManagedConnectorAccounts(
    request: ManagedConnectorAccountListRequest,
    signal: AbortSignal
  ): Promise<ManagedConnectorAccountListResponse>;
  getManagedConnectorAccount(
    managedConnectionId: string,
    signal: AbortSignal
  ): Promise<ManagedConnectorAccount>;
  startManagedConnectorAuthentication(
    request: ManagedConnectorAuthenticationCreateRequest,
    signal: AbortSignal
  ): Promise<ManagedConnectorAuthenticationState>;
  getManagedConnectorAuthenticationState(
    flowId: string,
    signal: AbortSignal
  ): Promise<ManagedConnectorAuthenticationState>;
  executeManagedConnectorOperation(
    request: ManagedExecutionRequest,
    signal: AbortSignal
  ): Promise<ManagedConnectorExecutionResponse>;
  getManagedConnectorExecutionReceipt(
    attemptId: string,
    signal: AbortSignal
  ): Promise<ManagedConnectorExecutionReceiptStatus>;
}

/** Optional hosted notification discovery; mutation authority uses the durable owner outbox. */
export interface ManagedConnectorEventCloudPort {
  listManagedConnectorEventDefinitions(
    request: Omit<ConnectorEventPageRequest, 'signal'>,
    signal: AbortSignal
  ): Promise<ManagedConnectorEventDefinitionPage>;
}

/** Trusted local broker context attached to one server-created provider command. */
export interface ManagedConnectorProviderExecutionContext {
  hostedRevisionId: string;
  agentId: string;
  attemptIndex: number;
  grantScopeVersion: number;
  /** Which hosted scope `grantScopeVersion` names (DOR-2439). */
  grantSubject?: 'agent' | 'every_agent';
  attribution: ManagedConnectorExecutionContext['attribution'];
  /**
   * A checked read-only Linear query (DOR-5645): sent as the hosted checked-query request, with
   * `hostedRevisionId` as the read revision that proves the agent's Read grant.
   */
  checkedQuery?: {
    readonly document: string;
    readonly variables: Readonly<Record<string, unknown>>;
    readonly documentHash: string;
  };
}

/** Construction dependencies for {@link ManagedCloudConnectorProvider}. */
export interface ManagedCloudConnectorProviderOptions {
  instanceId: ConnectorProviderInstanceId;
  cloud: ManagedConnectorCloudPort & Partial<ManagedConnectorEventCloudPort>;
  /** Resolve context by command object identity; undefined fails closed. */
  executionContext: (
    command: ConnectorProviderExecuteCommand
  ) => ManagedConnectorProviderExecutionContext | undefined;
}

function providerAccount(account: ManagedConnectorAccount): ProviderConnectedAccount {
  return {
    externalAccountRef: account.managedConnectionId as ConnectorExternalAccountRef,
    toolkit: account.toolkit,
    label: account.label,
    status: account.authenticationStatus,
    custody: 'managed',
  };
}

/**
 * The service's own refusal codes that mean it will not connect this app from
 * here EVER, whatever the person does in DorkOS: it has no sign-in setup for
 * the app (`connection_setup_missing`), or managed connections are switched
 * off for this account.
 */
const SERVICE_NOT_READY_CODES: ReadonlySet<string> = new Set([
  MANAGED_CONNECTOR_ERROR_CODES.connectionSetupMissing,
  MANAGED_CONNECTOR_ERROR_CODES.managedConnectorsUnavailable,
]);

/**
 * Turn a refusal the service gave for good into the port's typed refusal, or
 * `undefined` for anything trying again could fix: no answer, a timeout, a
 * bare 5xx from something in front of the service, an answer that made no sense.
 *
 * `connection_setup_conflict` means the service has a sign-in setup for the
 * app but it failed the service's own safety check: also permanent until the
 * service side is fixed, but a fault rather than a gap, so it is told apart.
 *
 * A bare `unavailable` cloud code (sent with a 503) means the service hit a
 * transient failure — a network error or timeout — while looking up its own
 * sign-in setup; that is temporary, so it maps to `service_unavailable`
 * rather than the permanent `service_not_ready`.
 *
 * The service's `reason` text is never passed on. It is written for its own
 * logs and can be technical, so the person is shown copy chosen by the code.
 */
function finalStartRefusal(error: unknown): ConnectStartRefusedError | undefined {
  if (!(error instanceof ManagedConnectorCloudError)) return undefined;
  if (error.code === 'unauthorized' || error.code === 'permission_upgrade_required') {
    return new ConnectStartRefusedError('account_link_required', { cause: error });
  }
  if (error.code === 'unavailable' && error.cloudCode !== undefined) {
    if (SERVICE_NOT_READY_CODES.has(error.cloudCode)) {
      return new ConnectStartRefusedError('service_not_ready', { cause: error });
    }
    if (error.cloudCode === MANAGED_CONNECTOR_ERROR_CODES.connectionSetupConflict) {
      return new ConnectStartRefusedError('setup_needs_fix', { cause: error });
    }
    if (error.cloudCode === 'unavailable') {
      return new ConnectStartRefusedError('service_unavailable', { cause: error });
    }
  }
  return undefined;
}

/** Refusals that may pass: too slow a request, and too many of them. */
const PASSING_REFUSALS: ReadonlySet<number> = new Set([408, 429]);

/**
 * Whether the service plainly said no: a 4xx, or no link to ask over. One that may pass stays
 * an outcome nobody confirmed.
 */
function isRefusal(error: unknown): boolean {
  if (error instanceof ManagedConnectorLinkRequiredError) return true;
  if (!(error instanceof ManagedConnectorCloudError) || error.status === undefined) return false;
  return error.status >= 400 && error.status < 500 && !PASSING_REFUSALS.has(error.status);
}

/**
 * What a hosted refusal of a checked query means: a 4xx is the service saying no before it read
 * anything, so the agent hears that plainly, and never to try again soon. Anything else (no answer,
 * a 5xx) is left to the caller, which treats it as an outcome nobody confirmed.
 *
 * @param error - What the cloud call threw.
 */
function checkedQueryRefusal(error: unknown): ConnectorProviderExecuteResult | undefined {
  if (!isRefusal(error)) return undefined;
  return {
    status: 'error',
    code: 'MANAGED_CHECKED_QUERY_REFUSED',
    message:
      'DorkOS’s servers didn’t run this Linear query, so nothing was read. Tell the person if it keeps happening.',
    retryable: false,
  };
}

/**
 * ConnectorProvider backed by the linked instance's authenticated CloudLinkManager.
 *
 * The adapter never holds a cloud token or calls fetch. Hosted managed connection
 * IDs remain private provider references inside the local connection registry.
 */
export class ManagedCloudConnectorProvider implements ConnectorProvider {
  readonly type = MANAGED_CLOUD_PROVIDER_TYPE;
  readonly events?: ConnectorEventCapability;
  private eventsAvailable = false;
  readonly instanceId: ConnectorProviderInstanceId;
  readonly #cloud: ManagedConnectorCloudPort;
  readonly #executionContext: ManagedCloudConnectorProviderOptions['executionContext'];

  constructor(options: ManagedCloudConnectorProviderOptions) {
    this.instanceId = options.instanceId;
    this.#cloud = options.cloud;
    this.#executionContext = options.executionContext;
    if (options.cloud.listManagedConnectorEventDefinitions) {
      this.events = {
        listDefinitions: async ({ signal, ...request }) => {
          try {
            const page = await options.cloud.listManagedConnectorEventDefinitions!(request, signal);
            this.eventsAvailable = true;
            return {
              status: 'ok',
              definitions: page.definitions.map(({ hostedDefinitionId, ...metadata }) => ({
                ...metadata,
                providerDefinitionRef: hostedDefinitionId,
              })),
              ...(page.nextCursor && { nextCursor: page.nextCursor }),
            };
          } catch (error) {
            this.eventsAvailable = false;
            throw error;
          }
        },
        // Instance-side code never controls private hosted physical triggers.
        // Consent mutations are exact owner commands in ManagedAuthoritySyncService.
        reconcileTrigger: async () => ({ status: 'unavailable' }),
        createTrigger: async () => ({ status: 'denied', code: 'AUTHORITY_CHANGED' }),
        setTriggerEnabled: async () => ({ status: 'denied', code: 'AUTHORITY_CHANGED' }),
        deleteTrigger: async () => ({ status: 'denied', code: 'AUTHORITY_CHANGED' }),
        verifyWebhook: async () => ({
          status: 'rejected',
          code: 'HOSTED_SIGNATURE_BOUNDARY_REQUIRED',
        }),
      };
    }
  }

  getCapabilities(): ConnectorCapabilities {
    return {
      instanceId: this.instanceId,
      type: this.type,
      supportsMultiAccount: true,
      custody: 'managed',
      capabilities: {
        catalog: { status: 'available' },
        authentication: { status: 'available' },
        accounts: { status: 'available' },
        operations: { status: 'available' },
        execution: { status: 'available' },
        triggers: this.eventsAvailable
          ? { status: 'available' }
          : {
              status: 'unsupported',
              reason: 'Notification availability has not been confirmed for this account.',
            },
      },
      features: {},
    };
  }

  async listToolkitPage(request: ConnectorCatalogPageRequest) {
    const page = await this.#cloud.listManagedConnectorCatalog(
      {
        version: 1,
        ...(request.cursor !== undefined && { cursor: request.cursor }),
        limit: request.limit,
      },
      request.signal
    );
    return {
      status: 'ok' as const,
      toolkits: page.toolkits,
      ...(page.nextCursor !== undefined && { nextCursor: page.nextCursor }),
      truncated: page.truncated,
    };
  }

  async resolveToolkitVersion(toolkit: string, signal: AbortSignal) {
    const result = await this.#cloud.resolveManagedConnectorToolkitVersion(
      { version: 1, toolkit },
      signal
    );
    if (result.status === 'unsupported') return result;
    return {
      status: 'ok' as const,
      toolkit: result.toolkit,
      toolkitVersion: result.toolkitVersion,
    };
  }

  async listOperationSchemas(request: ConnectorOperationPageRequest) {
    const result = await this.#cloud.listManagedConnectorOperationSchemas(
      {
        version: 1,
        toolkit: request.toolkit,
        toolkitVersion: request.toolkitVersion,
        ...(request.cursor !== undefined && { cursor: request.cursor }),
        limit: request.limit,
      },
      request.signal
    );
    if (result.status === 'unsupported') return result;
    return {
      status: 'ok' as const,
      page: {
        operations: result.operations.map(({ hostedRevisionId, ...operation }) => ({
          ...operation,
          providerRevisionRef: hostedRevisionId,
          providerInstanceId: this.instanceId,
          discoveredAt: new Date().toISOString(),
        })),
        ...(result.nextCursor !== undefined && { nextCursor: result.nextCursor }),
        truncated: result.truncated,
      },
    };
  }

  async execute(command: ConnectorProviderExecuteCommand): Promise<ConnectorProviderExecuteResult> {
    if (command.signal.aborted) {
      return {
        status: 'cancelled',
        code: 'CANCELLED_BEFORE_DISPATCH',
        message: 'The operation was cancelled before it was sent.',
      };
    }
    const context = this.#executionContext(command);
    if (!context) {
      return {
        status: 'error',
        code: 'MANAGED_EXECUTION_CONTEXT_REQUIRED',
        message: 'Managed account access could not be verified.',
        retryable: false,
      };
    }
    // Built before the last re-check, so a request that can't be built is never counted as sent.
    const request = context.checkedQuery
      ? checkedQueryRequest(command, context, context.checkedQuery)
      : this.#executionRequest(command, context);
    if (!(await command.authorizeDispatch())) {
      return {
        status: 'error',
        code: 'AUTHORITY_CHANGED_BEFORE_DISPATCH',
        message: 'Access changed before the operation was sent.',
        retryable: false,
      };
    }
    let response: ManagedConnectorExecutionResponse;
    try {
      response = await this.#cloud.executeManagedConnectorOperation(request, command.signal);
    } catch (error) {
      if (error instanceof ManagedConnectorLinkRequiredError) {
        return {
          status: 'error',
          code: 'MANAGED_LINK_REQUIRED',
          message:
            'This computer isn’t linked to a DorkOS account, so nothing was sent. Ask the person to link it in Settings › DorkOS account in the DorkOS app.',
          retryable: false,
        };
      }
      const refused = context.checkedQuery ? checkedQueryRefusal(error) : undefined;
      if (refused) return refused;
      const lost = await this.#withoutAnswer(command, request, error);
      const result = settleRead(command.operation, lost);
      const cloudError = error instanceof ManagedConnectorCloudError ? error : undefined;
      logger.warn('[ManagedCloud] Execution ended without an answer', {
        code: cloudError?.code,
        status: cloudError?.status,
        cloudCode: cloudError?.cloudCode,
        timedOut: cloudError?.timedOut,
        outcome: result.status,
      });
      return result;
    }
    const result = await this.#resultOf(command, request, response);
    // One held for the owner's approval hasn't run, so it stays as it is.
    return response.state === 'held' ? result : settleRead(command.operation, result);
  }

  /** What an answer from the service means for the agent. */
  async #resultOf(
    command: ConnectorProviderExecuteCommand,
    attempt: ManagedAttemptIds,
    response: ManagedConnectorExecutionResponse
  ): Promise<ConnectorProviderExecuteResult> {
    if (response.state === 'pending' && !isRepeatableRead(command.operation)) {
      const settled = await this.#settledByReceipt(command, attempt);
      if (settled) return settled;
    }
    if ('receipt' in response) {
      const answered = response.state === 'completed' && isReceiptOf(response.receipt, attempt);
      return answered
        ? response.result
        : resultOfReceipt(response.receipt, attempt, command.operation);
    }
    return outcomeUnknown(
      'MANAGED_RESULT_UNAVAILABLE',
      'The hosted service has not confirmed a result for this attempt.'
    );
  }

  /** What became of an attempt that was sent, and whose answer never came. Never sends it again. */
  async #withoutAnswer(
    command: ConnectorProviderExecuteCommand,
    attempt: ManagedAttemptIds,
    error: unknown
  ): Promise<ConnectorProviderExecuteResult> {
    const refused = isRefusal(error);
    if (isRepeatableRead(command.operation)) return refused ? readRefused() : readFailed();
    const settled = refused ? undefined : await this.#settledByReceipt(command, attempt);
    return (
      settled ??
      outcomeUnknown(
        'MANAGED_EXECUTION_OUTCOME_UNKNOWN',
        'DorkOS’s servers didn’t confirm whether the action ran. Check the app before trying again.'
      )
    );
  }

  /** What the hosted receipt says about an attempt, or `undefined` when none came. */
  async #settledByReceipt(
    command: ConnectorProviderExecuteCommand,
    attempt: ManagedAttemptIds
  ): Promise<ConnectorProviderExecuteResult | undefined> {
    const receipt = await awaitReceipt({
      ask: (signal) => this.#cloud.getManagedConnectorExecutionReceipt(attempt.attemptId, signal),
      // The service writes the receipt's row shortly before it runs the action, so none yet
      // (404) may be one a moment later.
      isRefusal: (error) =>
        isRefusal(error) && !(error instanceof ManagedConnectorCloudError && error.status === 404),
      signal: command.signal,
    });
    return receipt && resultOfReceipt(receipt, attempt, command.operation);
  }

  /** The hosted request for one agent's exact action. */
  #executionRequest(
    command: ConnectorProviderExecuteCommand,
    context: ManagedConnectorProviderExecutionContext
  ) {
    return ManagedConnectorExecutionRequestSchema.parse({
      version: 1,
      logicalOperationId: command.logicalOperationId,
      attemptId: command.attemptId,
      attemptIndex: context.attemptIndex,
      managedConnectionId: command.externalAccountRef,
      agentId: context.agentId,
      // The named-agent scope stays implicit so the request keeps the exact
      // bytes an older hosted service already accepts.
      ...(context.grantSubject === 'every_agent' ? { grantSubject: 'every_agent' } : {}),
      grantScopeVersion: context.grantScopeVersion,
      attribution: context.attribution,
      revision: {
        hostedRevisionId: context.hostedRevisionId,
        operationSlug: command.operation.operationSlug,
        toolkitVersion: command.operation.toolkitVersion,
        schemaHash: command.operation.schemaHash,
      },
      arguments: command.arguments,
    });
  }

  async listToolkits(): Promise<ConnectorToolkit[]> {
    const signal = new AbortController().signal;
    const page = await this.listToolkitPage({ limit: 100, signal });
    if (page.truncated) {
      throw new Error('Managed connector catalog requires paginated discovery.');
    }
    return page.toolkits;
  }

  async startConnect(
    toolkit: string,
    opts?: { label?: string; returnTo?: string }
  ): Promise<ConnectStart> {
    const request: ManagedConnectorAuthenticationCreateRequest = {
      version: 1,
      requestId: randomUUID(),
      toolkit,
      ...(opts?.label !== undefined && { label: opts.label }),
    };
    let state: ManagedConnectorAuthenticationState;
    try {
      state = await this.#startAuthentication(request, opts?.returnTo);
    } catch (error) {
      throw finalStartRefusal(error) ?? error;
    }
    return {
      flowId: state.flowId,
      ...(state.state === 'pending' && state.authorizeUrl
        ? { authorizeUrl: state.authorizeUrl }
        : {}),
    };
  }

  /**
   * Ask the service to start, offering the way back into the app when there
   * is one. A service older than `returnTo` reads this request strictly and
   * refuses a key it does not know with a 400 before it records anything, so
   * that refusal is answered by asking once more, with the same request id and
   * without the field: connecting works exactly as it did before, minus the
   * way back.
   */
  async #startAuthentication(
    request: ManagedConnectorAuthenticationCreateRequest,
    returnTo: string | undefined
  ): Promise<ManagedConnectorAuthenticationState> {
    if (returnTo === undefined) {
      return this.#cloud.startManagedConnectorAuthentication(request, new AbortController().signal);
    }
    try {
      return await this.#cloud.startManagedConnectorAuthentication(
        { ...request, returnTo },
        new AbortController().signal
      );
    } catch (error) {
      if (!(error instanceof ManagedConnectorCloudError) || error.status !== 400) throw error;
      logger.info('[Connectors] Managed service declined the way back; starting without it');
      return this.#cloud.startManagedConnectorAuthentication(request, new AbortController().signal);
    }
  }

  async pollConnect(flowId: string): Promise<ConnectPoll> {
    const state = await this.#cloud.getManagedConnectorAuthenticationState(
      flowId,
      new AbortController().signal
    );
    if (state.state === 'connected') {
      return { status: 'connected', account: providerAccount(state.account) };
    }
    if (state.state === 'starting' || state.state === 'pending') return { status: 'pending' };
    return {
      status: 'failed',
      error: state.state === 'expired' ? 'Managed account sign-in expired.' : state.reason,
    };
  }

  async listAccounts(opts?: { toolkit?: string }): Promise<ProviderConnectedAccount[]> {
    const page = await this.#cloud.listManagedConnectorAccounts(
      {
        version: 1,
        ...(opts?.toolkit !== undefined && { toolkit: opts.toolkit }),
        limit: 100,
      },
      new AbortController().signal
    );
    if (page.nextCursor) {
      throw new Error('Managed connector accounts require paginated discovery.');
    }
    return page.accounts.map(providerAccount);
  }

  async disconnect(_externalAccountRef: ConnectorExternalAccountRef): Promise<void> {
    throw new Error('Managed connection changes require owner authority synchronization.');
  }
}

/**
 * Program execution HTTP boundary: running one exact action by API key.
 * What a program reads (the accounts, actions and notifications an agent may
 * use, and its usage) is on the capability mount
 * (`services/connectors/program-doors/program-door-capabilities.ts`), as the
 * owner's usage is (`resources/owner-management-capabilities.ts`, DOR-4978).
 */
import { Hono, type Context, type Handler } from 'hono';
import { routePath } from 'hono/route';
import { z } from 'zod';
import {
  ConnectorProgramExecutionRequestSchema,
  ConnectorExecutionTargetSchema,
} from '@dorkos/shared/connector-schemas';
import type { ApiEnv } from '../http/api-chain.js';
import { problem, readJsonBody, sendProblem, validationProblem } from '@dorkos/http-kit';
import { honoRequestFacts } from '../http/request-facts.js';
import { resolveProgramPrincipal } from '../lib/http/connector-program-bar.js';
import {
  APPROVAL_TOKEN_HEADER,
  CapabilityGateRefusal,
  CapabilityToolError,
  type CapabilityRegistry,
} from '../services/core/capabilities/index.js';
import { ConnectorAccessQueryError } from '../services/connectors/execution/access-query-service.js';
import type { ConnectorExecutionAuthorizationService } from '../services/connectors/execution/authorization-service.js';
import type { ConnectorProgramPrincipalService } from '../services/connectors/principal/program-principal-service.js';
import type { ServerPrincipalProof } from '../services/core/connections-lease/index.js';
import {
  migrationHealthGate,
  type ConnectorOwnerBoundaryDeps,
} from './connector-owner-boundary.js';
import type { ConnectorRegistry } from '../services/connectors/registry.js';
import { logUnknownFailure } from '../services/connectors/unknown-failure.js';
import { managedCloudErrorResponse } from './managed-cloud-error.js';
import { ACCESS_QUERY_PROBLEM, sendConnectorProblem } from './connector-problems.js';
import { gateResponse, toolRefusalProblem } from './capability-refusals.js';
import { callerAccountFacts } from './caller-account-facts.js';
import { PROGRAM_KEY_ROUTES as KEY } from '../services/connectors/principal/program-key-routes.js';

/** Dependencies for the public connector execution boundary. */
export interface ConnectorExecutionRouterDeps extends ConnectorOwnerBoundaryDeps {
  /** Stable connector migration health. */
  readonly connectorRegistry: Pick<ConnectorRegistry, 'migrationHealth'>;
  /** Capability registry that owns preflight, tier approval, and broker invocation. */
  readonly capabilities: Pick<CapabilityRegistry, 'invoke'>;
  /** Immutable classification resolver; callers cannot choose the capability tier. */
  readonly authorization: Pick<ConnectorExecutionAuthorizationService, 'capabilityIdForTarget'>;
  /** API-key principal minting and credential liveness. */
  readonly programPrincipals: Pick<ConnectorProgramPrincipalService, 'mint'>;
}

/**
 * The program principal an API key proves, minted for this one request: the check the capability
 * mount's connector doors for programs run too (`lib/http/connector-program-bar.ts`).
 *
 * @returns The principal, or the refusal to answer with.
 */
function programPrincipalOf(
  c: Context<ApiEnv>,
  deps: ConnectorExecutionRouterDeps
): ServerPrincipalProof | Response {
  const outcome = resolveProgramPrincipal(honoRequestFacts(c), deps);
  return outcome.ok ? outcome.caller : sendProblem(c, outcome.problem);
}

/** The approval token the caller retried with, if any. */
function approvalToken(c: Context<ApiEnv>): string | undefined {
  const value = c.env.incoming.headers[APPROVAL_TOKEN_HEADER];
  return (Array.isArray(value) ? value[0] : value)?.trim() || undefined;
}

/**
 * The answer for an error a program route caught; anything it does not know
 * is thrown on.
 */
function programErrorResponse(c: Context<ApiEnv>, error: unknown): Response {
  if (error instanceof CapabilityGateRefusal) return gateResponse(c, error.decision);
  if (error instanceof ConnectorAccessQueryError) {
    return sendConnectorProblem(c, ACCESS_QUERY_PROBLEM[error.code], error);
  }
  if (error instanceof z.ZodError) {
    // The detail names the first field and what it needs (`validationProblem`).
    return validationProblem(c, error);
  }
  if (error instanceof CapabilityToolError) {
    return sendProblem(c, toolRefusalProblem(error.payload));
  }
  const managed = managedCloudErrorResponse(c, error);
  if (managed) return managed;
  throw error;
}

/**
 * Create the program execution routes.
 *
 * @param deps - The capability registry and the deployment owner.
 * @returns The routes, mounted at `/api/connectors`.
 */
export function createConnectorExecutionRoutes(deps: ConnectorExecutionRouterDeps): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();

  router.use(migrationHealthGate(deps.connectorRegistry));

  const execute =
    (surface: 'rest' | 'cli'): Handler<ApiEnv> =>
    async (c) => {
      const principal = programPrincipalOf(c, deps);
      if (principal instanceof Response) return principal;
      const inputResult = ConnectorProgramExecutionRequestSchema.safeParse(
        readJsonBody(c, { emptyAs: {} })
      );
      if (!inputResult.success) return programErrorResponse(c, inputResult.error);
      const { agentId, ...targetValue } = inputResult.data;
      const target = ConnectorExecutionTargetSchema.parse(targetValue);
      const controller = new AbortController();
      c.env.outgoing.once('close', () => controller.abort());
      const token = approvalToken(c);
      try {
        const capabilityId = deps.authorization.capabilityIdForTarget(principal, target);
        // The key's level decides a change here as it does on `/invoke` (DOR-5325).
        const { keyWrites } = await callerAccountFacts(honoRequestFacts(c));
        const result = await deps.capabilities.invoke(capabilityId, target, {
          serverPrincipal: principal,
          ...(keyWrites ? { keyWrites } : {}),
          connectorAgentId: agentId,
          connectorSurface: surface,
          ...(token ? { approvalToken: token } : {}),
          retryChannel: 'http-header',
          signal: controller.signal,
        });
        return c.json(result as object);
      } catch (error) {
        try {
          return programErrorResponse(c, error);
        } catch (unexpected) {
          logUnknownFailure({ method: c.req.method, route: routePath(c) }, unexpected);
          return problem(c, 'internal_error', {
            detail: 'DorkOS couldn’t run that service call. Try again.',
          });
        }
      }
    };

  router.on(KEY.executions.method, KEY.executions.path, execute('rest'));
  router.on(KEY.cliExecutions.method, KEY.cliExecutions.path, execute('cli'));

  return router;
}

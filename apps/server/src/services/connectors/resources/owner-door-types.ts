/**
 * The services the owner's management doors (`owner-management-capabilities.ts`) and a
 * program's own reads (`../program-doors/program-door-capabilities.ts`) use, kept apart so the connection doors'
 * deps (`owner-capabilities.ts`) can extend them without the two files
 * importing each other.
 *
 * @module services/connectors/resources/owner-door-types
 */
import type { ConnectorAgentApproval } from '@dorkos/shared/connector-schemas';
import type { AccessNarrowingService } from '../access/access-narrowing.js';
import type { ConnectorAgentAllowanceService } from '../access/agent-allowances.js';
import type { ConnectorGrantExclusionService } from '../access/grant-exclusions.js';
import type { ConnectorAgentRequestService } from '../agent-request-service.js';
import type { ConnectorEventAccessQueryService } from '../events/access-query-service.js';
import type { ConnectorAccessQueryService } from '../execution/access-query-service.js';
import type { ConnectorManagementReviewService } from '../management-review-service.js';
import type { ConnectorReconciliationService } from '../reconciliation-service.js';
import type { ConnectorAppActionsService } from './app-actions-service.js';

/** What the owner's management doors read, beside the connection doors' deps. */
export interface ConnectionManagementDeps {
  /** Programs' requests for an account change, as the owner reviews them and the program reads its own. */
  readonly reviews: Pick<
    ConnectorManagementReviewService,
    'create' | 'get' | 'list' | 'getProgramStatus'
  >;
  /** Agents' requests for an app; absent while agent identity is off. */
  readonly agentRequests?: Pick<
    ConnectorAgentRequestService,
    'getForOwner' | 'listForOwner' | 'pollAuthentication' | 'resolve' | 'startAuthentication'
  >;
  /**
   * Another agent's approval of a request, as the field the owner's item spreads in
   * (`approvedBy`), read by the request's own id (Security M1 on #3575).
   */
  readonly agentApprovals?: (requestId: string) => { approvedBy?: ConnectorAgentApproval };
  /** Which agents may use what. */
  readonly reconciliation: Pick<
    ConnectorReconciliationService,
    'preview' | 'revokeEveryAgent' | 'apply'
  >;
  /** Undo of an agent's change to an agent's access. */
  readonly narrowing: Pick<AccessNarrowingService, 'undo'>;
  /** What an app lets agents do, read on demand and kept. */
  readonly actions: Pick<ConnectorAppActionsService, 'list'>;
  /** Agents left out of a connection's every-agent share. */
  readonly exclusions: Pick<ConnectorGrantExclusionService, 'leaveOut' | 'letBackIn' | 'list'>;
  /** The agents a person lets change things in an app unasked (DOR-5645). */
  readonly allowances: Pick<ConnectorAgentAllowanceService, 'allow' | 'stop' | 'list'>;
  /** The owner's usage of connected apps, and what one agent may use and did, as a program reads it. */
  readonly usage: Pick<
    ConnectorAccessQueryService,
    'listOperatorUsage' | 'listAgentUsage' | 'listConnections' | 'listOperations'
  >;
  /** The notifications an agent may receive, as a program reads them; absent, a fault. */
  readonly eventAccess?: Pick<ConnectorEventAccessQueryService, 'listSubscriptions'>;
}

/**
 * A connector hand group with the owner's and a program's doors the capability mount serves
 * beside it (DOR-4978), in the app's order, so a route test reaches every
 * path the group used to answer.
 *
 * @module routes/__tests__/connector-owner-doors
 */
import type { Hono } from 'hono';

import type { ApiEnv } from '../../http/api-chain.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import type { MountedGroup } from '../../http/__tests__/hono-group-listener.js';
import type { AccountDecisionPolicy } from '../../lib/http/account-decision-bar.js';
import type { ConnectorProgramPolicy } from '../../lib/http/connector-program-bar.js';
import type { ConnectorRegistry } from '../../services/connectors/registry.js';
import {
  connectionOwnerDomain,
  type ConnectionOwnerDeps,
} from '../../services/connectors/resources/owner-capabilities.js';
import { connectionCatalogDomain } from '../../services/connectors/catalog/catalog-capability.js';
import { connectionManagementDomain } from '../../services/connectors/resources/owner-management-capabilities.js';
import { connectionListDomain } from '../../services/connectors/owner-lists/owner-list-capabilities.js';
import { connectionAccountDomain } from '../../services/connectors/owner-accounts/owner-account-capabilities.js';
import { connectionAllowanceDomain } from '../../services/connectors/owner-access/agent-allowance-capabilities.js';
import { connectionRequestDomain } from '../../services/connectors/owner-requests/owner-request-capabilities.js';
import { connectionPullRequestDomain } from '../../services/connectors/pull-request-states/pull-request-state-capability.js';
import { connectionEventDomain } from '../../services/connectors/events/owner-event-capabilities.js';
import { connectionProgramDomain } from '../../services/connectors/program-doors/program-door-capabilities.js';
import {
  connectionAccessDomain,
  type ConnectionAccessDeps,
} from '../../services/connectors/owner-access/owner-access-capabilities.js';
import { connectorStoreUnavailable } from '../connector-owner-boundary.js';
import { managedCloudRefusalCode } from '../managed-cloud-error.js';

/** What a group's deps may carry for the doors: the bar's policy, and the store's health. */
type DoorDeps = AccountDecisionPolicy &
  Partial<Pick<ConnectorProgramPolicy, 'programPrincipals'>> & {
    registry?: Pick<ConnectorRegistry, 'migrationHealth'>;
    connectorRegistry?: Pick<ConnectorRegistry, 'migrationHealth'>;
  };

/**
 * The owner's and a program's doors on the mount, then the hand group at `/api/connectors`.
 *
 * @param build - The hand group's factory.
 * @param deps - Its deps, which also hold the services the doors read.
 * @param extra - Services the doors read under another name (`usage`).
 */
export function withOwnerDoors<D extends DoorDeps>(
  build: (deps: D) => Hono<ApiEnv>,
  deps: D,
  extra: Partial<ConnectionOwnerDeps> = {}
): MountedGroup[] {
  const store = deps.registry ?? deps.connectorRegistry;
  const ports = {
    accountDecision: deps,
    // A group with no key mint proves no key, so the doors that need one refuse.
    connectorProgram: { programPrincipals: { mint: () => undefined }, ...deps },
    ...(store ? { prechecks: { 'connector-store': () => connectorStoreUnavailable(store) } } : {}),
  };
  // A connection's notification doors read the notification group's own deps (`events`).
  const owned = { cloudRefusalCode: managedCloudRefusalCode, events: deps, ...deps, ...extra };
  const doors = {
    connectionOwnerDeps: owned as unknown as ConnectionOwnerDeps,
    connectionAccessDeps: owned as unknown as ConnectionAccessDeps,
  };
  return [
    capabilityGroup(connectionOwnerDomain, doors, ports),
    capabilityGroup(connectionManagementDomain, doors, ports),
    capabilityGroup(connectionListDomain, doors, ports),
    capabilityGroup(connectionAccountDomain, doors, ports),
    capabilityGroup(connectionAllowanceDomain, doors, ports),
    capabilityGroup(connectionAccessDomain, doors, ports),
    capabilityGroup(connectionRequestDomain, doors, ports),
    capabilityGroup(connectionPullRequestDomain, doors, ports),
    capabilityGroup(connectionEventDomain, doors, ports),
    capabilityGroup(connectionCatalogDomain, doors, ports),
    capabilityGroup(connectionProgramDomain, doors, ports),
    { path: '/api/connectors', routes: build(deps) },
  ];
}

/** A grant change's answer that holds to its schema, as `connectors.apply_reconciliation` checks. */
export const APPLIED_GRANTS = {
  connectionId: 'connection-a',
  reconciliationStatus: 'ready',
  grants: [],
  authoritySync: { status: 'ready' },
} as const;

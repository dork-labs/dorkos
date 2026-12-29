/**
 * Every capability domain on `/api/connectors` that shares the owner's connection-door deps (`connectionOwnerDeps`),
 * in the order the registry composes them, so the composition root and the docs registry list
 * them once.
 *
 * @module services/connectors/owner-access/owner-door-domains
 */
import type { CapabilityDomain } from '../../core/capabilities/capability-definition.js';
import { connectionAccountDomain } from '../owner-accounts/owner-account-capabilities.js';
import { connectionListDomain } from '../owner-lists/owner-list-capabilities.js';
import { connectionOwnerDomain } from '../resources/owner-capabilities.js';
import { connectionCatalogDomain } from '../catalog/catalog-capability.js';
import { connectionManagementDomain } from '../resources/owner-management-capabilities.js';
import { connectionRequestDomain } from '../owner-requests/owner-request-capabilities.js';
import { connectionAllowanceDomain } from './agent-allowance-capabilities.js';
import { connectionEventDomain } from '../events/owner-event-capabilities.js';
import { connectionPullRequestDomain } from '../pull-request-states/pull-request-state-capability.js';
import { connectionProgramDomain } from '../program-doors/program-door-capabilities.js';

/**
 * The connection doors on `/api/connectors` (DOR-4978): the owner's behind the account-decision
 * bar, then the app catalog, which names no account, and a program's own reads by its API key.
 */
export const CONNECTION_OWNER_DOOR_DOMAINS: readonly CapabilityDomain[] = [
  connectionOwnerDomain,
  connectionManagementDomain,
  connectionListDomain,
  connectionAccountDomain,
  // Which agents change an app without asking (DOR-5645).
  connectionAllowanceDomain,
  // Agents' requests, the preview, Undo of an access change and an app's actions (DOR-4978).
  connectionRequestDomain,
  // Whether the pull requests on the app's lists are open, merged or closed (DOR-5458).
  connectionPullRequestDomain,
  // A connection's notifications: its updates, the ones set up, the source and removing one.
  connectionEventDomain,
  // Which apps DorkOS can connect.
  connectionCatalogDomain,
  // What a program reads by its API key, behind the connector-program bar.
  connectionProgramDomain,
];

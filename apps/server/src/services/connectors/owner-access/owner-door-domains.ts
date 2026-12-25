/**
 * Every capability domain that shares the owner's connection-door deps (`connectionOwnerDeps`),
 * in the order the registry composes them, so the composition root and the docs registry list
 * them once.
 *
 * @module services/connectors/owner-access/owner-door-domains
 */
import type { CapabilityDomain } from '../../core/capabilities/capability-definition.js';
import { connectionAccountDomain } from '../owner-accounts/owner-account-capabilities.js';
import { connectionListDomain } from '../owner-lists/owner-list-capabilities.js';
import { connectionOwnerDomain } from '../resources/owner-capabilities.js';
import { connectionManagementDomain } from '../resources/owner-management-capabilities.js';
import { connectionRequestDomain } from '../owner-requests/owner-request-capabilities.js';
import { connectionAllowanceDomain } from './agent-allowance-capabilities.js';
import { connectionEventDomain } from '../events/owner-event-capabilities.js';

/** The owner's connection doors on `/api/connectors`, behind the account-decision bar (DOR-4978). */
export const CONNECTION_OWNER_DOOR_DOMAINS: readonly CapabilityDomain[] = [
  connectionOwnerDomain,
  connectionManagementDomain,
  connectionListDomain,
  connectionAccountDomain,
  // Which agents change an app without asking (DOR-5645).
  connectionAllowanceDomain,
  // Agents' requests, the preview, Undo of an access change and an app's actions (DOR-4978).
  connectionRequestDomain,
  // A connection's notifications: its updates, the ones set up, the source and removing one.
  connectionEventDomain,
];

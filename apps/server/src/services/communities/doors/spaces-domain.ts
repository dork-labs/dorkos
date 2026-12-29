/**
 * The owner's side of a space they are connected to, on every server (DOR-4978): their agents
 * there, direct messages, and their own conduct.
 *
 * @module services/communities/doors/spaces-domain
 */
import type { CapabilityDomain } from '../../core/capabilities/capability-definition.js';
import { spaceAgentCapabilities } from './space-agent-capabilities.js';
import { spaceConductCapabilities } from './space-conduct-capabilities.js';
import { spaceDirectMessageCapabilities } from './space-direct-message-capabilities.js';

/** What the owner does in a space, each behind the `space-owner` bar and the spaces switch. */
export const spacesDomain: CapabilityDomain = {
  name: 'spaces',
  capabilities: [
    ...spaceAgentCapabilities,
    ...spaceDirectMessageCapabilities,
    ...spaceConductCapabilities,
  ],
};

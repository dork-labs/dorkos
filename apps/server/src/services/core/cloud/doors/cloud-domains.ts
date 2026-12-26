/**
 * Every DorkOS account capability the mount serves, in the order it serves them (DOR-4978): the
 * plain reads, the held writes, the organization and credits reads, the hosted-space reads,
 * the writes that take no hold and the link flow's read. The composition root hands over what they take from other
 * domains (`self-description/dorkos-registry.ts`), and a route test hands its own.
 *
 * @module services/core/cloud/doors/cloud-domains
 */
import type { CapabilityDomain } from '../../capabilities/capability-definition.js';
import { createCloudReadDomain, type CloudAccountReads } from '../cloud-read-capabilities.js';
import { createCloudAccountDomain, type CloudAccountPorts } from '../cloud-account-capabilities.js';
import { createCloudOrgReadDomain } from './cloud-org-reads.js';
import { cloudLinkReadDomain } from './cloud-link-read.js';
import { createHostedSpaceReadDomain, type HostedSpacePorts } from './hosted-space-reads.js';
import { createCloudOwnerWriteDomain, type CloudOwnerWritePorts } from './cloud-owner-writes.js';

/** What the account's capabilities take from other domains, all together. */
export type CloudDomainPorts = CloudAccountReads &
  CloudAccountPorts &
  HostedSpacePorts &
  CloudOwnerWritePorts;

/**
 * The DorkOS account's capability domains, each named `cloud`.
 *
 * @param ports - What they take from other domains; see {@link CloudDomainPorts}.
 */
export function createCloudDomains(ports: CloudDomainPorts): CapabilityDomain[] {
  return [
    createCloudReadDomain(ports),
    createCloudAccountDomain(ports),
    createCloudOrgReadDomain(),
    createHostedSpaceReadDomain(ports),
    createCloudOwnerWriteDomain(ports),
    cloudLinkReadDomain,
  ];
}

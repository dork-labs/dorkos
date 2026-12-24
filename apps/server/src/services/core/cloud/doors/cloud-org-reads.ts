/**
 * The DorkOS account's organization and credits reads as capabilities the mount serves, on the
 * paths the app always used (ADR 261123-170830, DOR-4978):
 *
 * | Capability               | Path                                    |
 * | ------------------------ | --------------------------------------- |
 * | `cloud.list_orgs`        | `GET /api/cloud/orgs`                   |
 * | `cloud.list_org_seats`   | `GET /api/cloud/orgs/{orgId}/seats`     |
 * | `cloud.list_org_members` | `GET /api/cloud/orgs/{orgId}/members`   |
 * | `cloud.get_credits`      | `GET /api/cloud/credits`                |
 *
 * Like the account's other reads (`cloud-read-capabilities.ts`), the hand routes asked nobody
 * who was calling: they carry no credential and change nothing. So none is person-only and none
 * gets an MCP tool; on an agent computer the account is the hub's, and these ids are refused on
 * every door (`HUB_ACCOUNT_READS`). Each list is the first page the service answers, passed on
 * as it parsed: `{ available: false }` when this computer is not linked or the service does not
 * serve it, and `502 upstream_unavailable` with a fixed sentence when it fails.
 *
 * @module services/core/cloud/doors/cloud-org-reads
 */
import { z } from 'zod';
import type {
  CloudCreditsStatus,
  CloudMembersResponse,
  CloudOrgsResponse,
  CloudSeatsResponse,
} from '@dorkos/shared/cloud-schemas';

import {
  defineCapability,
  type CapabilityDomain,
} from '../../capabilities/capability-definition.js';
import { listMembers, listOrgs, listSeats } from '../plan.js';
import { creditsStatus } from '../credits-runtimes.js';
import { readFailed } from '../cloud-read-capabilities.js';
import {
  CloudMembersSchema,
  CloudOrgsSchema,
  CloudSeatsSchema,
  CreditsStatusSchema,
} from './cloud-door-schemas.js';

/** Why these reads need no permission area. */
const AREA_NOTE = 'reading the DorkOS account’s own organizations, seats and credits';

/** The organization a path names. */
const OrgInput = z.object({ orgId: z.string().describe('The organization’s id.') });

/** `cloud.list_orgs`: the organizations this account belongs to. */
const listOrgsCapability = defineCapability({
  id: 'cloud.list_orgs',
  title: 'List the DorkOS account’s organizations',
  description:
    'The organizations the DorkOS account belongs to: the first page the service answers, ' +
    'passed on as it parsed. `{ "available": false }` when this computer is not linked or the ' +
    'service does not serve them.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({}),
  output: CloudOrgsSchema,
  surfaces: { http: { method: 'get', path: '/api/cloud/orgs' } },
  invoke: async (): Promise<CloudOrgsResponse> => {
    try {
      const orgs = await listOrgs();
      return orgs === null ? { available: false } : { available: true, orgs };
    } catch (err) {
      return readFailed(err, 'organizations');
    }
  },
});

/** `cloud.list_org_seats`: one organization's seats. */
const listSeatsCapability = defineCapability({
  id: 'cloud.list_org_seats',
  title: 'List one organization’s seats',
  description:
    'One organization’s seats: the first page the service answers, passed on as it parsed. ' +
    '`{ "available": false }` when this computer is not linked or the service does not serve them.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: OrgInput,
  output: CloudSeatsSchema,
  surfaces: { http: { method: 'get', path: '/api/cloud/orgs/{orgId}/seats' } },
  invoke: async (_deps, { orgId }): Promise<CloudSeatsResponse> => {
    try {
      const seats = await listSeats(orgId);
      return seats === null ? { available: false } : { available: true, seats };
    } catch (err) {
      return readFailed(err, 'seats');
    }
  },
});

/** `cloud.list_org_members`: who could hold a person seat. */
const listMembersCapability = defineCapability({
  id: 'cloud.list_org_members',
  title: 'List who could hold a person seat',
  description:
    'One organization’s members: the first page the service answers. `{ "available": false }` ' +
    'when this computer is not linked or the service does not serve them.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: OrgInput,
  output: CloudMembersSchema,
  surfaces: { http: { method: 'get', path: '/api/cloud/orgs/{orgId}/members' } },
  invoke: async (_deps, { orgId }): Promise<CloudMembersResponse> => {
    try {
      const members = await listMembers(orgId);
      return members === null ? { available: false } : { available: true, members };
    } catch (err) {
      return readFailed(err, 'members');
    }
  },
});

/** `cloud.get_credits`: whether DorkOS credits can be chosen here, and what is owed the person. */
const getCreditsCapability = defineCapability({
  id: 'cloud.get_credits',
  title: 'Read whether DorkOS credits can be chosen here',
  description:
    'Which runtimes DorkOS credits reach, who chose them as a default, and the notices owed ' +
    'about choices made for the person. Carries no credential, address or amount.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({}),
  output: CreditsStatusSchema,
  surfaces: { http: { method: 'get', path: '/api/cloud/credits' } },
  invoke: async (): Promise<CloudCreditsStatus> => creditsStatus(),
});

/** The DorkOS account's organization and credits reads, in the cloud domain. */
export const createCloudOrgReadDomain = (): CapabilityDomain => ({
  name: 'cloud',
  capabilities: [
    listOrgsCapability,
    listSeatsCapability,
    listMembersCapability,
    getCreditsCapability,
  ],
});

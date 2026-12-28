/**
 * The `/api/cloud` hand groups with the account capabilities the mount serves
 * beside them (DOR-4978), in the app's order, with the server's own prechecks,
 * so a route test reaches every path the group used to answer.
 *
 * @module routes/__tests__/cloud-account-doors
 */
import type { Hono } from 'hono';

import type { ApiEnv } from '../../http/api-chain.js';
import type { CapabilityDoorPorts } from '../capability-dispatch.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import type { MountedGroup } from '../../http/__tests__/hono-group-listener.js';
import { createCloudDomains } from '../../services/core/cloud/doors/cloud-domains.js';
import { CLOUD_FOLDER_READS } from '../../services/core/cloud/cloud-read-capabilities.js';
import {
  communityMoveUploads,
  type CommunityMoveUploads,
} from '../../services/core/cloud/community-move-upload.js';
import { getCloudLinkManager } from '../../services/core/auth/cloud-link.js';
import { spacesEnabled } from '../../services/communities/spaces-config.js';
import cloudRouter from '../cloud.js';
import { officialSpaceRefusal } from '../../middleware/spaces-enabled.js';

/** What a test may set about the account capabilities. */
export interface CloudDoorOptions {
  /** Prechecks that replace the server's own (`precheckOf`). */
  prechecks?: CapabilityDoorPorts['prechecks'];
  /** Where moves' uploads run; the process-wide registry by default. */
  uploads?: CommunityMoveUploads;
  /** Spaces are off, and this is the official space's server: the one the hint may name. */
  officialOnlyOrigin?: () => string | null;
}

/**
 * The mount's account capabilities, as boot serves them.
 *
 * @param options - What the test sets; see {@link CloudDoorOptions}. A test of a hand group it
 *   mounts without its gate leaves that gate's precheck out the same way.
 */
export function cloudAccountDoors(options: CloudDoorOptions = {}): MountedGroup {
  const { uploads = communityMoveUploads, officialOnlyOrigin: origin } = options;
  const prechecks: CloudDoorOptions['prechecks'] = origin
    ? { 'official-space': (method) => officialSpaceRefusal(method, () => ({ origin })) }
    : options.prechecks;
  const domains = createCloudDomains({
    ...CLOUD_FOLDER_READS,
    linkSummary: () => getCloudLinkManager().getSummary(),
    startLink: (start) => getCloudLinkManager().startLink(start),
    cancelLink: () => getCloudLinkManager().cancelLink(),
    checkLink: () => getCloudLinkManager().checkLink(),
    unlink: () => getCloudLinkManager().unlink(),
    spacesEnabled,
    uploads,
    officialOnlyOrigin: origin ?? (() => null),
  });
  const domain = { name: 'cloud', capabilities: domains.flatMap((d) => d.capabilities) };
  return capabilityGroup(domain, {}, prechecks ? { prechecks } : undefined);
}

/**
 * The account capabilities, then a hand group at `path`.
 *
 * @param routes - The hand group; the whole `/api/cloud` router by default.
 * @param path - Where it mounts.
 * @param options - What the test sets; see {@link cloudAccountDoors}.
 */
export function cloudGroups(
  routes: Hono<ApiEnv> = cloudRouter,
  path = '/api/cloud',
  options: CloudDoorOptions = {}
): MountedGroup[] {
  return [cloudAccountDoors(options), { path, routes }];
}

/**
 * Each account write held for "Confirm it's you" in `cloud-owner-bar.test.ts`,
 * by its row's name, with the statement its hand route held (kind and sheet
 * sentence): the doors on the mount hold the same through `runAccountWrite`
 * (DOR-4978, Security t2d R1). Resending a move is still a hand route.
 */
export const HELD_ACCOUNT_WRITES = new Map<string, readonly [string, string] | undefined>([
  ['start a link', ['cloud.link', 'Link this computer to a DorkOS account.']],
  ['assign a seat', ['cloud.seats', 'Assign this DorkOS account seat.']],
  ...(['portal', 'topup', 'checkout'] as const).map(
    (page) =>
      [`open the ${page} page`, ['cloud.billing', 'Open the DorkOS account billing page.']] as const
  ),
  ['request an export', ['cloud.export', 'Export your DorkOS account data.']],
  ['request deletion', ['cloud.delete', 'Request deletion of your DorkOS account.']],
  ['start a space', ['cloud.space', 'Create a space on your DorkOS account.']],
  ['take a claim link', ['cloud.space', 'Open the link that chooses this space’s owner.']],
  ['keep a space', ['cloud.space', 'Choose which DorkOS spaces stay open.']],
  ['reopen a space', ['cloud.space', 'Reopen this space on your DorkOS account.']],
  ['resend a move', undefined],
]);

/**
 * The account capabilities, then the hosted-space group at its mount with neither its
 * gate nor the two space prechecks: a test of the routes themselves.
 *
 * @param routes - The hosted-space group.
 * @param uploads - Where moves' uploads run, shared with the hand group.
 */
export function ungatedSpaceGroups(
  routes: Hono<ApiEnv>,
  uploads?: CommunityMoveUploads
): MountedGroup[] {
  return cloudGroups(routes, '/api/cloud/communities', {
    prechecks: { 'hosted-spaces': () => undefined, 'official-space': () => undefined },
    ...(uploads ? { uploads } : {}),
  });
}

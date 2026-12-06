/**
 * The `/api/cloud` hand groups with the account doors the capability mount
 * serves beside them (DOR-4978), in the app's order, with the server's own prechecks
 * hands the mount, so a route test reaches every path the group used to answer.
 *
 * @module routes/__tests__/cloud-account-doors
 */
import type { Hono } from 'hono';

import type { ApiEnv } from '../../http/api-chain.js';
import type { CapabilityDoorPorts } from '../capability-dispatch.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import type { MountedGroup } from '../../http/__tests__/hono-group-listener.js';
import { createCloudAccountDomain } from '../../services/core/cloud/cloud-account-capabilities.js';
import { getCloudLinkManager } from '../../services/core/auth/cloud-link.js';
import cloudRouter from '../cloud.js';

/**
 * The mount's account doors, as boot serves them.
 *
 * @param prechecks - Prechecks that replace the server's own (`precheckOf`). A test of a hand
 *   group it mounts without its gate leaves that gate's precheck out the same way.
 */
export function cloudAccountDoors(prechecks?: CapabilityDoorPorts['prechecks']): MountedGroup {
  const domain = createCloudAccountDomain({
    startLink: (options) => getCloudLinkManager().startLink(options),
  });
  return capabilityGroup(domain, {}, prechecks ? { prechecks } : undefined);
}

/**
 * The account doors, then a hand group at `path`.
 *
 * @param routes - The hand group; the whole `/api/cloud` router by default.
 * @param path - Where it mounts.
 * @param prechecks - The doors' prechecks; see {@link cloudAccountDoors}.
 */
export function cloudGroups(
  routes: Hono<ApiEnv> = cloudRouter,
  path = '/api/cloud',
  prechecks?: CapabilityDoorPorts['prechecks']
): MountedGroup[] {
  return [cloudAccountDoors(prechecks), { path, routes }];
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
 * The account doors, then the hosted-space group at its mount with neither its
 * gate nor the doors' `hosted-spaces` precheck: a test of the routes themselves.
 *
 * @param routes - The hosted-space group.
 */
export function ungatedSpaceGroups(routes: Hono<ApiEnv>): MountedGroup[] {
  return cloudGroups(routes, '/api/cloud/communities', { 'hosted-spaces': () => undefined });
}

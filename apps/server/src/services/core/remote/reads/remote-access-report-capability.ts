/**
 * Where remote access stands, as the capability the mount serves on
 * `GET /api/remote-access/report` (DOR-4978): the one report the Control
 * Center row, the beacon and the command palette read.
 *
 * The hand route asked nobody who was calling, so neither does this read: an
 * agent or a key reads it as it could before, now also through `dorkos call`,
 * and gets no MCP tool for it. It carries no secret and writes nothing. Withdrawing
 * sits beside it in this domain, behind the `front-door` caller bar
 * (`../doors/remote-access-withdraw-capability.ts`), and so do starting setup and choosing a
 * mode, which wait for "Confirm it's you" (`../doors/remote-access-action-capabilities.ts`), and
 * closing, with no bar (`../doors/remote-access-close-capability.ts`). Turning the person's own
 * tunnel on and off rides with it, in its own `tunnel` domain ({@link createRemoteAccessDomains}).
 *
 * @module services/core/remote/reads/remote-access-report-capability
 */
import { z } from 'zod';
import { RemoteAccessReportSchema, type RemoteAccessReport } from '@dorkos/shared/schemas';

import {
  defineCapability,
  type CapabilityDomain,
} from '../../capabilities/capability-definition.js';
import {
  createRemoteAccessWithdraw,
  type RemoteAccessWithdrawPort,
} from '../doors/remote-access-withdraw-capability.js';
import {
  createRemoteAccessClose,
  type RemoteAccessClosePort,
} from '../doors/remote-access-close-capability.js';
import {
  createRemoteAccessActions,
  type RemoteAccessActionsPort,
  type RemoteAccessHost,
} from '../doors/remote-access-action-capabilities.js';
import { createTunnelDomain } from '../doors/tunnel-close-capability.js';

/** What the domain's actions need from the managed remote coordinator. */
type RemoteAccessCoordinatorPort = RemoteAccessWithdrawPort &
  RemoteAccessClosePort &
  RemoteAccessActionsPort;

/** The running server's coordinator, late-imported: it is built when its module loads. */
async function liveCoordinator(): Promise<RemoteAccessCoordinatorPort> {
  const { managedRemoteCoordinator } = await import('../live/managed-remote.js');
  return managedRemoteCoordinator;
}

/**
 * The remote access read and its four actions: start setup, choose a mode, withdraw, close.
 *
 * Each parameter is {@link createRemoteAccessDomains}'s.
 */
function createRemoteAccessDomain(
  report: () => Promise<RemoteAccessReport>,
  coordinator: () => Promise<RemoteAccessCoordinatorPort>,
  host: (() => RemoteAccessHost | undefined) | undefined
): CapabilityDomain {
  return {
    name: 'remote-access',
    capabilities: [
      defineCapability({
        id: 'remote-access.report',
        title: 'Read where remote access stands',
        description:
          'Which way of reaching this computer from elsewhere is chosen (off, your own tunnel or ' +
          'managed), where it stands, its address while it works, and how managed setup is ' +
          'going. Never a key or a token. A read: it changes nothing.',
        tier: 'observe',
        area: null,
        areaNote: 'reading this computer’s own settings and statuses',
        input: z.object({}),
        output: RemoteAccessReportSchema,
        surfaces: { http: { method: 'get', path: '/api/remote-access/report' } },
        invoke: async () => report(),
      }),
      ...createRemoteAccessActions(coordinator, host),
      createRemoteAccessWithdraw(coordinator),
      createRemoteAccessClose(coordinator),
    ],
  };
}

/**
 * The remote access domain and the person's own tunnel's, as the running server serves them.
 *
 * @param report - Where remote access stands right now; read on each call.
 * @param coordinator - The actions' coordinator; the running server's by default.
 * @param host - The login check and the own tunnel for setup and mode; the installed one by default.
 * @returns Both domains, remote access first.
 */
export function createRemoteAccessDomains(
  report: () => Promise<RemoteAccessReport>,
  coordinator: () => Promise<RemoteAccessCoordinatorPort> = liveCoordinator,
  host?: () => RemoteAccessHost | undefined
): [remoteAccess: CapabilityDomain, tunnel: CapabilityDomain] {
  return [createRemoteAccessDomain(report, coordinator, host), createTunnelDomain()];
}

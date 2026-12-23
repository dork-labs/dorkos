/**
 * Withdrawing managed remote access, as the capability the mount serves on
 * `POST /api/remote-access/withdraw` (DOR-4978): the same answers the hand route had.
 *
 * **The owner at the front door** (`http.callerBar: 'front-door'`, subject `remote access`,
 * `lib/http/front-door-bar.ts`): the bars the hand route ran, in its order and words, before the
 * input is read, on the REST path and on `/invoke` alike: the cookie bar under login, the
 * trusted-caller bar, the connection bar (at this computer or on an encrypted connection), then
 * `refuseFrontDoorChange`. Below the mount a call has no pass and is refused `person_only`.
 * There is no MCP tool. Never the login bar: withdrawing works with login or Cloud down.
 *
 * It answers once the local withdrawal has started, with the full report; Cloud's answer arrives
 * as a `tunnel_status` event, as before. The central network list still refuses it on the REST
 * path from the network, and the mount refuses it from the network on `/invoke`.
 *
 * @module services/core/remote/doors/remote-access-withdraw-capability
 */
import { z } from 'zod';
import { RemoteAccessReportSchema, type RemoteAccessReport } from '@dorkos/shared/schemas';

import {
  defineCapability,
  type CapabilityDefinition,
} from '../../capabilities/capability-definition.js';

/** What the withdrawal needs from the managed remote coordinator. */
export interface RemoteAccessWithdrawPort {
  /** Where remote access stands right now. */
  report: () => Promise<RemoteAccessReport>;
  /** Withdraw managed access here and ask Cloud to forget it; not awaited. */
  withdraw: () => Promise<unknown>;
}

/**
 * The withdrawal, over a coordinator.
 *
 * @param port - The coordinator's report and withdrawal; read on each call.
 * @returns The capability, served on `/api/remote-access/withdraw`.
 */
export function createRemoteAccessWithdraw(
  port: () => Promise<RemoteAccessWithdrawPort>
): CapabilityDefinition {
  return defineCapability({
    id: 'remote-access.withdraw',
    title: 'Withdraw managed remote access',
    description:
      'Turns DorkOS managed remote access off on this computer and asks DorkOS Cloud to forget ' +
      'it, then answers with where remote access stands. Works with login or Cloud down. Only ' +
      'the owner, at this computer or on an encrypted connection, using the app.',
    tier: 'act',
    area: null,
    areaNote: 'the owner’s own remote access; agents never change it',
    input: z.object({}),
    output: RemoteAccessReportSchema,
    surfaces: {
      http: {
        method: 'post',
        path: '/api/remote-access/withdraw',
        audience: 'person',
        callerBar: 'front-door',
        frontDoorSubject: 'remote access',
      },
    },
    invoke: async () => {
      const coordinator = await port();
      void coordinator.withdraw();
      return coordinator.report();
    },
  });
}

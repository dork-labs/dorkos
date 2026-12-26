/**
 * Where the person's own tunnel stands, as the capability the mount serves on
 * `GET /api/tunnel/status` (DOR-4978): the same answer and refusal the hand route had.
 *
 * **Anyone but an agent may read it** (DOR-3650): the status carries this computer's public
 * address. The person reads it, and so does a program holding one of their keys; a caller that
 * says it is an agent, here or anywhere, is refused `403 person_only`. The answer comes from the
 * real request (`context.request.notAnAgentCaller`, `readCallerPrincipal`), the same rule that
 * decides who hears `tunnel_status` on `GET /api/events`, so the two cannot drift. Below the mount
 * there is no request, so a call is refused. There is no MCP tool.
 *
 * @module services/core/remote/doors/tunnel-status-capability
 */
import { z } from 'zod';
import { TunnelStatusSchema, type TunnelStatus } from '@dorkos/shared/schemas';

import { defineCapability, ownRefusals } from '../../capabilities/capability-definition.js';
import {
  logUnexpectedFailure,
  UNEXPECTED_FAILURE,
} from '../../../../lib/http/unexpected-failure.js';

/** The running server's reader, installed by the tunnel routes (`routes/tunnel.ts`). */
let wired: (() => TunnelStatus) | undefined;

/**
 * Install the running server's way to read the tunnel's status, or clear it. The tunnel routes
 * install it when they are built, as they do the close, so this folder does not import the tunnel
 * manager.
 *
 * @param next - Reads the status now; `undefined` clears it.
 */
export function setOwnTunnelStatusReader(next: (() => TunnelStatus) | undefined): void {
  wired = next;
}

const refusals = ownRefusals({
  TUNNEL_STATUS_PERSON_ONLY: {
    status: 403,
    code: 'person_only',
    detail: 'Agents can’t read remote access.',
    when: 'the caller presents an agent identity',
  },
  ...UNEXPECTED_FAILURE,
});

/** `tunnel.get_status`: whether the person's own tunnel is on, and its public address. */
export const tunnelStatusCapability = defineCapability({
  id: 'tunnel.get_status',
  title: 'Read your own tunnel’s status',
  description:
    'Whether your own tunnel is on, connected or reconnecting, its public address, and ' +
    'which kind of forwarding runs. The person, or a program holding one of their keys, may ' +
    'read it; a caller presenting an agent identity may not. Live changes arrive on ' +
    '`GET /api/events` as `tunnel_status`, to the same callers.',
  tier: 'observe',
  area: null,
  areaNote: 'this computer’s public address; agents never read it',
  input: z.object({}),
  output: TunnelStatusSchema,
  surfaces: { http: { method: 'get', path: '/api/tunnel/status' } },
  httpErrors: refusals.httpErrors,
  invoke: async (_deps, _input, context) => {
    if (context.request?.notAnAgentCaller !== true) {
      throw refusals.refuse('TUNNEL_STATUS_PERSON_ONLY');
    }
    try {
      if (!wired) throw new Error('The tunnel routes have not installed their status reader yet.');
      return wired();
    } catch (err) {
      logUnexpectedFailure('tunnel.get_status', err);
      throw refusals.refuse('UNEXPECTED_FAILURE');
    }
  },
});

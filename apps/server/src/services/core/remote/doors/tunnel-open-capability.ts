/**
 * Turning on the person's own tunnel, as the capability the mount serves on `PUT /api/tunnel`
 * (DOR-4978): the same answers the hand route had.
 *
 * **The owner at the front door** (`http.callerBar: 'front-door'`, subject `your own tunnel`,
 * `lib/http/front-door-bar.ts`): opening a tunnel publishes this machine and saves
 * `tunnel.enabled`, an operator-only setting, so it clears the cookie bar under login, the
 * trusted-caller bar and the front door, in that order, before anything about the tunnel is read:
 * identity first, then the state of the world. The network never reaches it, and it declares no
 * network mode. There is no MCP tool.
 *
 * **"Confirm it's you"** (`http.stepUp`): a tunnel already open, no real login and no ngrok token
 * are each refused before anything is held. The settings the sheet was asked about are kept
 * sealed (`heldState`), so a change made while it is up refuses the confirm
 * (`precondition_failed`); the login and the running tunnel are looked at again then too.
 *
 * Turning it off runs no bar and never waits (`tunnel-close-capability.ts`): stopping only ever
 * narrows exposure.
 *
 * @module services/core/remote/doors/tunnel-open-capability
 */
import { z } from 'zod';

import {
  defineCapability,
  type CapabilityDefinition,
} from '../../capabilities/capability-definition.js';
import type { StepUpStatement } from '../../capabilities/declarations/step-up-hold.js';
import { refuseFrontDoor } from './front-door-refusals.js';

/** What turning the tunnel on needs. */
export interface OwnTunnelOpenPort {
  /**
   * What the confirm sheet holds, its `heldState` the tunnel settings as they are now.
   *
   * @throws The refusal, when the tunnel can't be turned on as things stand.
   */
  readonly statement: () => StepUpStatement;
  /**
   * Open the tunnel and save it as on.
   *
   * @param heldState - The sealed settings the person confirmed.
   * @returns The tunnel's address.
   * @throws The refusal, when things changed since, or it did not open.
   */
  readonly open: (heldState: string | undefined) => Promise<{ url: string | null }>;
}

/** The running server's port, installed by the tunnel routes (`routes/tunnel.ts`). */
let wired: OwnTunnelOpenPort | undefined;

/**
 * Install the running server's way to turn the tunnel on, or clear it. The tunnel routes install
 * it when they load, so this folder imports neither the tunnel manager nor the settings store.
 *
 * @param next - The running server's port; `undefined` clears it.
 */
export function setOwnTunnelOpener(next: OwnTunnelOpenPort | undefined): void {
  wired = next;
}

/**
 * Turning the person's own tunnel on.
 *
 * @param port - How to open it, read on each call: the one the tunnel routes installed by default.
 *   Until one is installed, a call fails as a failed start does.
 */
export function createTunnelOpen(
  port: () => OwnTunnelOpenPort | undefined = () => wired
): CapabilityDefinition {
  const tunnel = (): OwnTunnelOpenPort => port() ?? refuseFrontDoor('TUNNEL_START_FAILED');
  return defineCapability({
    id: 'tunnel.open_tunnel',
    title: 'Turn on your own tunnel',
    description:
      'Opens your own tunnel, saves it as on and answers with its address. Waits for the owner ' +
      'to confirm it’s them (`428`). Needs a real login and an ngrok auth token. A tunnel ' +
      'already on answers `409` with its address in `url`. Only the owner, using the app.',
    tier: 'act',
    area: null,
    areaNote: 'the owner’s own remote access; agents never change it',
    input: z.object({}),
    output: z.object({ url: z.string().nullable() }),
    surfaces: {
      http: {
        method: 'put',
        path: '/api/tunnel',
        audience: 'person',
        callerBar: 'front-door',
        frontDoorSubject: 'your own tunnel',
        stepUp: { subject: 'remote access', kind: 'setting' },
      },
    },
    httpErrors: {
      400: { description: '`tunnel_token_missing`: no ngrok auth token is saved.' },
      409: {
        description:
          'Already on (`tunnel_running`, its address in `url`), no real login yet ' +
          '(`auth_required_for_exposure`), or `TUNNEL_PORT` points where remote access can’t ' +
          'reach (`tunnel_port_mismatch`).',
      },
      412: { description: '`precondition_failed`: the tunnel’s settings changed since the ask.' },
      500: { description: '`internal_error`: the tunnel did not open.' },
    },
    stepUpHold: { action: 'tunnel.start', statement: () => tunnel().statement() },
    invoke: async (_deps, _input, context) => tunnel().open(context.heldState),
  });
}

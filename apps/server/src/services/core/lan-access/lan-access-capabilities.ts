/**
 * Network access (DOR-2930) as the capabilities the mount serves on `/api/lan-access` (DOR-4978):
 *
 * - `lan-access.status`: `GET`, whether it is on, and the addresses another device on the same
 *   network would use. The hand route asked nobody who was calling, so neither does this read.
 * - `lan-access.set`: `POST`, the switch.
 *
 * **Turning it on** is a person's decision about who can reach this computer. It clears the bars
 * opening the person's own tunnel clears, in the same order: the operator cookie under login, a
 * person rather than an agent, then the owner at the front door (`network access`,
 * `lib/http/front-door-bar.ts`). Then what this computer allows: that the switch works here, that
 * no environment setting decides instead, and a real login (`auth_required_for_exposure`, which
 * walks the app into owner setup). Then "Confirm it's you" holds it, and the confirm runs all of
 * it again. `PATCH /api/config` runs the same front-door bar on `server.lanAccess`, so neither is a
 * way around the other.
 *
 * **Turning it off** runs no bar and never waits for "Confirm it's you", as closing a tunnel does
 * not: it only narrows who can reach in. So the bar is asked per call (the `frontDoorPerCall`
 * request fact), and below the mount, where there is no request, the hold refuses every call.
 *
 * **A program's key** never turns it on, and is told so before a person could be asked
 * (`preflight`): no yes could let it. It needs Full autonomy to turn it off.
 *
 * Neither has an MCP tool.
 *
 * @module services/core/lan-access/lan-access-capabilities
 */
import { z } from 'zod';
import { LanAccessStatusSchema, type LanAccessStatus } from '@dorkos/shared/schemas';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDomain,
} from '../capabilities/capability-definition.js';
import type { CapabilityRequestFacts } from '../capabilities/context/request-facts.js';
import type { RebuiltRefusal } from '../capabilities/declarations/refusal-sentences.js';
import { LAN_ACCESS_UNSUPPORTED_MESSAGE } from './lan-access.js';

/** What the network access capabilities read and change. */
export interface LanAccessPort {
  /** Where network access stands right now. */
  readonly status: () => LanAccessStatus | Promise<LanAccessStatus>;
  /** What to say while no owner account exists for other devices to sign in as, else `null`. */
  readonly needsLogin: () => string | null | Promise<string | null>;
  /** Write the `server.lanAccess` setting. */
  readonly writeSetting: (enabled: boolean) => void | Promise<void>;
  /** Apply the setting, and say where it stands. */
  readonly reconcile: () => Promise<LanAccessStatus>;
}

/** The tool code every refusal to open network access throws. */
const LAN_ACCESS_REFUSED = 'LAN_ACCESS_REFUSED';

/** The refusal's problem, as the mount may send it: nothing its schema does not read. */
const RefusalSchema = z.object({
  problem: z.object({
    status: z.union([z.literal(403), z.literal(409)]),
    code: z.enum([
      'person_only',
      'operator_only',
      'lan_access_unsupported',
      'set_by_environment',
      'auth_required_for_exposure',
    ]),
    detail: z.string().min(1).max(1000),
  }),
});

/** Read a refusal back for the mount (`httpErrors.rebuilds`). */
function rebuilt(payload: unknown): RebuiltRefusal | undefined {
  const read = RefusalSchema.safeParse(payload);
  return read.success ? read.data.problem : undefined;
}

/** Refuse with the switch's own problem. */
function refuse(problem: { status: number; code: string; detail: string }): never {
  throw new CapabilityToolError({ code: LAN_ACCESS_REFUSED, error: problem.detail, problem });
}

/** Refuse to open network access for this request, or as this computer stands. */
async function assertMayOpen(
  port: LanAccessPort,
  request: CapabilityRequestFacts | undefined
): Promise<void> {
  if (!request?.frontDoorPerCall) {
    throw new CapabilityToolError({
      code: 'LAN_ACCESS_NEEDS_REQUEST',
      error: 'Network access is turned on through its own route.',
    });
  }
  const barred = request.frontDoorPerCall();
  if (barred) {
    refuse({ status: barred.status, code: barred.code, detail: barred.detail ?? barred.title });
  }
  const { supported, setByEnvironment } = await port.status();
  if (!supported) {
    const detail = LAN_ACCESS_UNSUPPORTED_MESSAGE;
    refuse({ status: 409, code: 'lan_access_unsupported', detail });
  }
  if (setByEnvironment !== null) {
    // The same setting the status reports as `setByEnvironment`.
    const detail = `${setByEnvironment} is set, so it decides where DorkOS listens.`;
    refuse({ status: 409, code: 'set_by_environment', detail });
  }
  const needsLogin = await port.needsLogin();
  if (needsLogin !== null) {
    refuse({ status: 409, code: 'auth_required_for_exposure', detail: needsLogin });
  }
}

/**
 * Network access: the read and the switch.
 *
 * @param port - The controller and the setting it follows; read on each call.
 */
export function createLanAccessDomain(port: LanAccessPort): CapabilityDomain {
  return {
    name: 'lan-access',
    capabilities: [
      defineCapability({
        id: 'lan-access.status',
        title: 'Read whether network access is on',
        description:
          'Whether devices on the same network may open DorkOS, whether that works on this ' +
          'computer, and the addresses they would use. A read: it changes nothing.',
        tier: 'observe',
        area: null,
        areaNote: 'reading this computer’s own settings and statuses',
        input: z.object({}),
        output: LanAccessStatusSchema,
        surfaces: { http: { method: 'get', path: '/api/lan-access' } },
        invoke: async () => port.status(),
      }),
      defineCapability({
        id: 'lan-access.set',
        title: 'Turn network access on or off',
        description:
          'Whether devices on the same network may open DorkOS. Turning it on is the owner’s, ' +
          'at this computer: it needs a login, and waits for them to confirm it’s them (`428`). ' +
          'Turning it off only narrows who can reach this computer, so the owner confirms nothing; ' +
          'an API key needs Full autonomy to turn it off.',
        tier: 'act',
        area: null,
        areaNote: 'only the owner opens it; turning it off narrows who can reach this computer',
        input: z.object({ enabled: z.boolean() }),
        output: LanAccessStatusSchema,
        surfaces: {
          http: {
            method: 'post',
            path: '/api/lan-access',
            requestFacts: ['frontDoorPerCall'],
            inputRefusal: {
              detail: 'Send { "enabled": true } or { "enabled": false }.',
              issues: true,
            },
            stepUp: { kind: 'setting', subject: 'Network access' },
          },
        },
        httpErrors: {
          403: {
            description:
              'Turning it on: `person_only` (an agent, a key, or no sign-in with login on) or ' +
              '`operator_only` (not the owner at this computer). Turning it on or off: `forbidden` ' +
              '(a key below Full autonomy, or an agent whose access is turned off).',
            rebuilds: { [LAN_ACCESS_REFUSED]: rebuilt },
          },
          409: {
            description:
              '`lan_access_unsupported`, `set_by_environment` (an environment setting decides ' +
              'where DorkOS listens), or `auth_required_for_exposure` (no owner account yet).',
          },
        },
        stepUpHold: {
          action: 'lan-access.enable',
          readsRequest: true,
          when: async ({ enabled }, _deps, call) => {
            if (enabled) await assertMayOpen(port, call.request);
            return enabled;
          },
          statement: (_deps, input) => ({
            target: 'network-access',
            input,
            reason: 'Let devices on your network open DorkOS.',
          }),
        },
        // Runs before the permission gate, and only refuses: a key opening network access hears the
        // hold's own refusal, and no card is raised. Every other caller hears it from the hold.
        preflight: async (_deps, { enabled }, context) => {
          if (enabled && context.keyWrites) await assertMayOpen(port, context.request);
          // It has no connected-app authority to bind, so the gate decides as it would without it.
          return undefined as never;
        },
        // The hold ran every bar just before this, on the request that runs it.
        invoke: async (_deps, { enabled }) => {
          await port.writeSetting(enabled);
          return port.reconcile();
        },
      }),
    ],
  };
}

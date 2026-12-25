/**
 * Three permission writes, served by the capability mount (DOR-4978) with the answers their hand
 * routes in `routes/permissions.ts` gave:
 *
 * - `permissions.set_preset`: `PUT /api/permissions/preset`, choose the preset;
 * - `permissions.set_defaults`: `PATCH /api/permissions/defaults`, change what agents may do by
 *   default;
 * - `permissions.undo_change`: `POST /api/permissions/history/{eventId}/reversal`, undo one change.
 *
 * **Only a person** (`http.callerBar: 'decision-authority'`, `lib/http/decision-authority-bar.ts`):
 * the two bars every permission write runs, before the input is read, on the REST path and on
 * `/invoke` alike. Its pass names the posture the write is recorded under ("Someone on this
 * computer" with login off, the signed-in account with it on). Below the mount a call has no pass
 * and is refused. No MCP tool: agents change permissions through their own tools, which ask.
 *
 * **"Confirm it's you" for a raise, and for every Undo** (`http.stepUp`, `what agents may do`): the
 * mount hands the statement built here to `runFrontDoorWrite`, the helper the hand routes called,
 * so the `428`, the held statement and the audit rows are theirs. Lowering answers at once.
 *
 * **From the network** a preset or a default may be lowered, never raised (DOR-3037): the hold's
 * `when` reads the request (`readsRequest`) and refuses a raise `not_from_network`, on the ask and
 * again on the confirm, before the confirmation is spent. An Undo can put back a looser setting,
 * and which way it goes is only known once it runs, so the mount refuses it from the network
 * before anything else (`network-reach.baseline.json`).
 *
 * The move is judged against the settings as they stand; a change made meanwhile is refused
 * (`412`), as the hand route's `expect` refused it, so nothing raises unconfirmed.
 *
 * @module services/core/permissions/doors/permission-write-capabilities
 */
import { z } from 'zod';
import {
  PatchPermissionDefaultsBodySchema,
  PermissionsResponseSchema,
  SetPermissionPresetBodySchema,
  UndoConflictResponseSchema,
  UndoPermissionChangeBodySchema,
  UndoPermissionChangeResponseSchema,
  type PermissionsResponse,
} from '@dorkos/shared/permissions';
import {
  PERSON_ONLY_CODE,
  PERSON_ONLY_MESSAGE,
  type HttpSurface,
} from '@dorkos/shared/capabilities';

import {
  CapabilityToolError,
  defineCapability,
  sealHeldState,
  type CapabilityDefinition,
} from '../../capabilities/capability-definition.js';
import type { HoldCall } from '../../capabilities/declarations/step-up-hold.js';
import type { CapabilityHandlerContext } from '../../capabilities/registry.js';
import type { defaultsPatchRaises, presetRaises } from '../../auth/sessions/network-raise-guard.js';
import type { PermissionWriter } from '../permission-history.js';
import type { PermissionService } from '../permission-service.js';
import type { PermissionError } from '../permission-values.js';

/** What the permission writes read and change, handed over at boot (`startup/steps/core-routes.ts`). */
export interface PermissionWrites {
  /** The one owner of every permission write. */
  readonly permissions: Pick<
    PermissionService,
    'getOverview' | 'setPreset' | 'setDefaults' | 'undo'
  >;
  /**
   * Who a person's write is recorded as, from the `decision-authority` bar's own pass
   * (`writerForDecisionPass`, `routes/permissions.ts`); `undefined` for anything that is not one.
   */
  readonly writerFor: (personBar: unknown) => PermissionWriter | undefined;
  /** Whether a preset move raises what agents may do (`network-raise-guard.ts`). */
  readonly presetRaises: typeof presetRaises;
  /** Whether a defaults patch raises it. */
  readonly defaultsPatchRaises: typeof defaultsPatchRaises;
}

let writes: PermissionWrites | undefined;

/**
 * Teach the permission writes where to write.
 *
 * @param next - The service and the judgments, or `undefined` at shutdown.
 */
export function setPermissionWrites(next: PermissionWrites | undefined): void {
  writes = next;
}

/** What the writes read and change, or a refusal while boot has not handed it over. */
function wired(): PermissionWrites {
  if (writes) return writes;
  throw new CapabilityToolError({ code: 'NOT_READY', error: 'DorkOS is still starting.' });
}

/** The service, once boot has handed it over. */
function wiredPermissionService(): PermissionWrites['permissions'] {
  return wired().permissions;
}

/** The permission service's refusal, as the mount's refusal table names it (`routes/permission-refusals.ts`). */
function isPermissionError(err: unknown): err is PermissionError {
  return err instanceof Error && err.name === 'PermissionError';
}

/** The service's refusal as these writes throw it: `PERMISSIONS_<code>`, an Undo's `conflicts` beside. */
function permissionToolError(code: string, details?: Record<string, unknown>): CapabilityToolError {
  return new CapabilityToolError({
    code: `PERMISSIONS_${code}`,
    error: 'The permission service refused that change.',
    ...(details ?? {}),
  });
}

/** Why these writes have no permission area: no agent can call them. */
const AREA_NOTE = 'a person’s own change to what agents may do; agents are refused';

/** The bar and the hold every one of these writes declares. */
const PERSON_WRITE = {
  audience: 'person',
  callerBar: 'decision-authority',
  stepUp: { kind: 'setting', subject: 'what agents may do' },
} as const satisfies Partial<HttpSurface>;

/** Who is refused, and a raise from the network (`not_from_network`, in the hand route's own sentence). */
const NETWORK_RAISE = {
  403: {
    description:
      '`person_only`: an agent, an approval token, or with login on an API key; ' +
      '`not_from_network`: a raise from a sign-in on your network.',
  },
} as const;

/** What a preset or defaults write answers with: the changes and the fresh view. */
const PermissionWriteResponseSchema = z.object({
  changes: z.array(z.record(z.string(), z.unknown())),
  permissions: PermissionsResponseSchema,
});

/** The settings a move was judged against, as the hold binds them. */
function fingerprint(now: Pick<PermissionsResponse, 'preset' | 'defaults'>): string {
  return JSON.stringify({ preset: now.preset, defaults: now.defaults });
}

/** Refuse a raise from the network; otherwise, whether the call raises. */
function heldUnlessFromNetwork(raises: boolean, call: HoldCall): boolean {
  if (raises && call.request?.fromNetwork) throw permissionToolError('NOT_FROM_NETWORK');
  return raises;
}

/** The refusal for settings that moved since the move was judged. */
function changedMeanwhile(): CapabilityToolError {
  return permissionToolError('PERMISSIONS_CHANGED');
}

/**
 * Refuse a write whose settings moved since it was judged: a confirmed one whose settings are not
 * the ones its sheet showed, or an unconfirmed one that now raises.
 */
function refuseIfMoved(
  context: CapabilityHandlerContext,
  now: PermissionsResponse,
  raises: boolean
): void {
  if (context.personConfirmedIt) {
    if (context.heldState !== undefined && sealHeldState(fingerprint(now)) !== context.heldState) {
      throw changedMeanwhile();
    }
  } else if (raises) {
    throw changedMeanwhile();
  }
}

/** Who the write is recorded as: from the bar's own pass, never from the request. */
function writerOf(context: CapabilityHandlerContext): PermissionWriter {
  const writer = wired().writerFor(context.personBar);
  if (!writer)
    throw new CapabilityToolError({ code: PERSON_ONLY_CODE, error: PERSON_ONLY_MESSAGE });
  return writer;
}

/** Run one service write, its refusal in the hand route's code and sentence. */
async function serviceWrite<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (err) {
    if (isPermissionError(err)) throw permissionToolError(err.code, err.details);
    throw err;
  }
}

/** `permissions.set_preset`: choose the preset every area starts from. */
const setPresetCapability = defineCapability({
  id: 'permissions.set_preset',
  title: 'Choose a preset',
  description:
    'Sets the preset every area starts from and clears the changes on top of the old one. ' +
    "`applyToAgents` also clears those agents' own settings, so they follow the new preset. " +
    'A raise waits for the owner to confirm it’s them (`428`), and from the network is ' +
    'refused; a move that loosens nothing answers at once. Records one `permission.changed` ' +
    'Activity event. A person’s only.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  network: 'handler-rules',
  input: SetPermissionPresetBodySchema,
  output: PermissionWriteResponseSchema,
  surfaces: { http: { method: 'put', path: '/api/permissions/preset', ...PERSON_WRITE } },
  httpErrors: NETWORK_RAISE,
  stepUpHold: {
    action: 'permissions.raise',
    readsRequest: true,
    when: async ({ preset, applyToAgents }, _deps, call) =>
      heldUnlessFromNetwork(
        wired().presetRaises(preset, applyToAgents, await wiredPermissionService().getOverview()),
        call
      ),
    statement: async (_deps, input) => ({
      target: 'preset',
      input,
      reason: 'Raise what every agent may do.',
      heldState: fingerprint(await wiredPermissionService().getOverview()),
    }),
  },
  invoke: async (_deps, input, context) => {
    const permissions = wiredPermissionService();
    const writer = writerOf(context);
    const now = await permissions.getOverview();
    refuseIfMoved(context, now, wired().presetRaises(input.preset, input.applyToAgents, now));
    // The direction was judged against `now`; a move made meanwhile is refused (412).
    const changes = await serviceWrite(() =>
      permissions.setPreset(
        { ...input, expect: { preset: now.preset, defaults: now.defaults } },
        writer
      )
    );
    return { changes, permissions: await permissions.getOverview() };
  },
});

/** `permissions.set_defaults`: change what agents may do by default. */
const setDefaultsCapability = defineCapability({
  id: 'permissions.set_defaults',
  title: 'Change what agents may do by default',
  description:
    'Sets areas and single actions to Blocked, Ask or Allowed for everyone; `null` removes a ' +
    "change. `applyToAgents` removes those agents' own settings for the same keys in the same " +
    'write. A raise waits for the owner to confirm it’s them (`428`), and from the network is ' +
    'refused; lowering answers at once. Records one `permission.changed` Activity event naming ' +
    'every agent touched. A person’s only.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  network: 'handler-rules',
  input: PatchPermissionDefaultsBodySchema,
  output: PermissionWriteResponseSchema,
  surfaces: { http: { method: 'patch', path: '/api/permissions/defaults', ...PERSON_WRITE } },
  httpErrors: NETWORK_RAISE,
  stepUpHold: {
    action: 'permissions.raise',
    readsRequest: true,
    when: async (input, _deps, call) =>
      heldUnlessFromNetwork(
        wired().defaultsPatchRaises(input, await wiredPermissionService().getOverview()),
        call
      ),
    statement: async (_deps, input) => ({
      target: 'defaults',
      input,
      reason: 'Raise what agents may do by default.',
      heldState: fingerprint(await wiredPermissionService().getOverview()),
    }),
  },
  invoke: async (_deps, input, context) => {
    const permissions = wiredPermissionService();
    const writer = writerOf(context);
    const now = await permissions.getOverview();
    refuseIfMoved(context, now, wired().defaultsPatchRaises(input, now));
    const changes = await serviceWrite(() => permissions.setDefaults(input, writer));
    return { changes, permissions: await permissions.getOverview() };
  },
});

/** `permissions.undo_change`: undo one recorded change, as a new change. */
const undoChangeCapability = defineCapability({
  id: 'permissions.undo_change',
  title: 'Undo one permission change',
  description:
    'Sets every key a recorded `permission.changed` event moved back to its value before, as one ' +
    "new change recorded with `surface: 'undo'` and `undoOf`. A key whose value changed since is " +
    'a conflict: a change to one target is refused (`412`, listing each conflict) and writes ' +
    'nothing, while a change that reached several sets back the ones that still match and ' +
    'reports the rest in `skipped`. `force` sets every key back. An Undo can put back a looser ' +
    'setting, so it waits for the owner to confirm it’s them (`428`), and from the network is ' +
    'refused. A person’s only.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: UndoPermissionChangeBodySchema.extend({
    eventId: z.string().min(1).max(200).describe('The recorded change to undo.'),
  }),
  output: UndoPermissionChangeResponseSchema,
  surfaces: {
    http: { method: 'post', path: '/api/permissions/history/{eventId}/reversal', ...PERSON_WRITE },
  },
  httpErrors: {
    412: {
      description:
        '`precondition_failed`, with `conflicts`: a key changed since; send `force` to set it back',
      schema: UndoConflictResponseSchema,
    },
  },
  // Every Undo is held: which way it goes is known only once it runs.
  stepUpHold: {
    action: 'permissions.raise',
    statement: (_deps, { eventId, ...body }) => ({
      target: eventId,
      input: body,
      reason: 'Undo a change to what agents may do.',
    }),
  },
  invoke: async (_deps, { eventId, ...body }, context) => {
    const writer = writerOf(context);
    return serviceWrite(() => wiredPermissionService().undo(eventId, body, writer));
  },
});

/** The permission writes the mount serves, composed into the permissions domain. */
export const permissionWriteCapabilities: readonly CapabilityDefinition[] = [
  setPresetCapability,
  setDefaultsCapability,
  undoChangeCapability,
];

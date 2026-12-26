/**
 * A person's yes to a mini app's code, served by the capability mount on `/api/extensions`
 * (DOR-516, DOR-3583; DOR-4978, once hand routes):
 *
 * | Capability               | Path                                     |
 * | ------------------------ | ---------------------------------------- |
 * | `extensions.approve_run` | `PUT /api/extensions/{id}/run-approval`  |
 * | `extensions.approve_set` | `POST /api/extensions/approve-set`       |
 *
 * The record they write is `extensions.approvedToRun` in `~/.dork/config.json`, classified
 * `operator-only`. Why that home and what the gate buys in each posture: see
 * `services/extensions/extension-load-policy.ts`.
 *
 * Both are behind the person bar on every door (`http.callerBar: 'person'`), and there is
 * deliberately no MCP tool for either: the agent surface is exactly the one that must not be
 * able to approve its own code. Neither declares a network mode, so a sign-in on the network is
 * refused, as the network level's refused-route list always did.
 *
 * ## The hold
 *
 * Everything that would refuse the yes is asked first (the copy, its files, the set), so a sheet
 * never opens for a yes that could not run. Then it waits on "Confirm it's you"
 * (`extension-power-hold.ts`), bound to the copy on disk and every power it declares
 * (`extension-approval-snapshot.ts`): a copy that changed while the sheet was up runs nothing.
 * On the confirm the same questions are asked again of the request that confirms.
 *
 * @module services/extensions/http-capabilities/extension-approve-capabilities
 */
import { z } from 'zod';
import {
  APPROVAL_SET_MAX_MEMBERS,
  ApprovalSetResultSchema,
  ApproveExtensionRequestSchema,
  ApproveExtensionSetRequestSchema,
  ExtensionTrustOfferSchema,
  STALE_SET_CODE,
  TOO_MANY_IN_SET_CODE,
  type ApproveExtensionSetRequest,
} from '@dorkos/shared/extension-approval-schemas';
import { ExtensionListItemSchema } from '@dorkos/shared/extension-list-schemas';
import type { ExtensionRecord } from '@dorkos/extension-api';

import {
  CapabilityToolError,
  defineCapability,
  ownRefusals,
} from '../../core/capabilities/capability-definition.js';
import type { RebuiltRefusal } from '../../core/capabilities/declarations/refusal-sentences.js';
import { logger } from '../../../lib/logger.js';
import type { ExtensionManager } from '../extension-manager.js';
import {
  approveExtensionSet,
  checkExtensionSetApproval,
  type ApprovalSetRefusal,
} from '../groups/extension-approval-set.js';
import {
  ApprovalRefusedError,
  UNPINNABLE_SENTENCE,
  UNREADABLE_SENTENCE,
  whyUnpinnable,
} from '../pin/extension-content-pin.js';
import { isExpectedCopy } from '../pin/extension-expected-copy.js';
import { extensionApprovalEffect } from '../step-up/extension-approval-snapshot.js';
import { APPROVAL_BAR, SAFE_EXT_ID } from './extension-door-words.js';
import {
  extensionPersonDepsOf,
  readyExtensionPersonDeps,
  type ExtensionPersonDeps,
} from './extension-person-capabilities.js';
import { allowingIsHeld, POWER_HOLD_FACTS, POWER_HOLD_REFUSALS } from './extension-power-hold.js';

/** Why these need no permission area. */
const AREA_NOTE = 'a person’s own yes to a mini app’s code, which no agent may give';

const runRefusals = ownRefusals({
  ...POWER_HOLD_REFUSALS,
  APPROVE_NOT_INSTALLED: {
    status: 404,
    code: 'not_found',
    detail: 'No extension named {id} is installed.',
    when: 'no such extension',
  },
  APPROVE_IS_CORE: {
    status: 409,
    code: 'conflict',
    detail: '{id} ships with DorkOS, so it needs no approval.',
    when: 'the extension ships with DorkOS',
  },
  APPROVE_LINKED_FILES: {
    status: 409,
    code: 'conflict',
    detail: UNPINNABLE_SENTENCE,
    when: 'its folder links to files outside it',
  },
  APPROVE_UNREADABLE_FILES: {
    status: 409,
    code: 'conflict',
    detail: UNREADABLE_SENTENCE,
    when: 'its files could not all be read',
  },
  APPROVE_CHANGED: {
    status: 412,
    code: 'precondition_failed',
    detail: 'This extension changed since you saw it. Nothing was turned on.',
    when: 'the copy or its files changed since the person saw it',
  },
  APPROVE_FAILED: {
    status: 500,
    code: 'internal_error',
    detail: 'Couldn’t allow the extension. Try again.',
    when: 'it could not be allowed; try again',
  },
});

/** Which copy a request named, or none: only its id. */
const RunInputSchema = z
  .object({
    id: z.string().regex(SAFE_EXT_ID).describe('The extension’s id.'),
    ...ApproveExtensionRequestSchema.partial().shape,
  })
  // Kept, so a body that names no copy is told apart from no body at all.
  .catchall(z.unknown())
  .refine((input) => input.version !== undefined || Object.keys(input).length === 1);
type RunInput = z.infer<typeof RunInputSchema>;

/** Turn a copy with no files a yes could name into its refusal. */
const unpinnable = (why: string): CapabilityToolError =>
  runRefusals.refuse(
    why === UNPINNABLE_SENTENCE ? 'APPROVE_LINKED_FILES' : 'APPROVE_UNREADABLE_FILES'
  );

/**
 * The extension a yes is about, once nothing would refuse it: installed, not DorkOS's own, still
 * the copy the person was shown, and one whose files the yes names.
 */
async function approvable(manager: ExtensionManager, input: RunInput): Promise<ExtensionRecord> {
  const record = manager.get(input.id);
  if (!record) throw runRefusals.refuse('APPROVE_NOT_INSTALLED');
  // DorkOS's own extensions are exempt by origin, so there is no approval to record for one.
  if (record.origin === 'core') throw runRefusals.refuse('APPROVE_IS_CORE');
  // The approval binds whatever copy is on disk NOW, so a card that went out of date (another
  // plugin took the id, a project folder reused it, the version moved) never approves the newcomer.
  const { version } = input;
  if (version !== undefined && !isExpectedCopy(record, { ...input, version })) {
    throw runRefusals.refuse('APPROVE_CHANGED');
  }
  // A yes names the files the person was shown (DOR-3068), so every copy but a dev link (approved
  // by path, DOR-2696) says which they were. One that names none was drawn for a copy DorkOS could
  // not check, or is out of date; either way the person reads why in plain words.
  if (!record.devLink && input.expectedDigest === undefined) {
    throw record.currentDigest
      ? runRefusals.refuse('APPROVE_CHANGED')
      : unpinnable(await whyUnpinnable(record));
  }
  return record;
}

/** A failure DorkOS did not expect: logged, and answered with the hand route's sentence. */
function failedToApprove(id: string, error: unknown): CapabilityToolError {
  if (error instanceof CapabilityToolError) return error;
  logger.error(`[Extensions] Failed to approve ${id}`, error);
  return runRefusals.refuse('APPROVE_FAILED');
}

/** Record who allowed one extension to run. */
async function recordAllowed(
  { activity, personActor }: ExtensionPersonDeps,
  allowed: { id: string; name: string },
  summary: string
): Promise<void> {
  await activity?.emit({
    ...personActor(),
    category: 'config',
    eventType: 'config.extension_updated',
    resourceType: 'extension',
    resourceId: allowed.id,
    resourceLabel: allowed.name,
    summary,
  });
}

/** `extensions.approve_run`: allow one extension to run its code. */
const approveRunCapability = defineCapability({
  id: 'extensions.approve_run',
  title: 'Turn on an extension waiting to run',
  description:
    'Records that a person allowed this extension to run code inside DorkOS, bound to the copy on ' +
    'disk (its folder and the plugin that carried it), and starts it. Send the version of the ' +
    'copy the person was shown, with its path, plugin, permissions and digest where the card ' +
    'had them: a copy that is no longer exactly that one is refused, so an old card can never ' +
    'turn on a copy that took its place. Clears any "Not now" for this id. It waits until the ' +
    'person confirms it’s them (`428`), but for the person at this computer while no owner ' +
    'exists. When the copy provably came from a source the person does not trust yet, the answer ' +
    'carries `trustOffer`, which the app shows once. Only a person.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: RunInputSchema,
  output: z.object({
    extension: ExtensionListItemSchema,
    trustOffer: ExtensionTrustOfferSchema.optional(),
  }),
  httpErrors: runRefusals.httpErrors,
  stepUpHold: {
    action: 'extension.grant',
    readsRequest: true,
    when: async (input, deps, { request }) => {
      const { manager } = await readyExtensionPersonDeps(deps);
      try {
        await approvable(manager, input);
      } catch (error) {
        throw failedToApprove(input.id, error);
      }
      return allowingIsHeld(request, runRefusals.refuse);
    },
    statement: (deps, { id }) => {
      const { manager } = extensionPersonDepsOf(deps);
      const record = manager.get(id);
      if (!record) throw runRefusals.refuse('APPROVE_NOT_INSTALLED');
      const current = () => extensionApprovalEffect(manager.get(id));
      const worked = current();
      return {
        target: id,
        input: worked,
        reason: `Allow ${record.manifest.name} to run.`,
        boundTo: { worked, current },
      };
    },
  },
  surfaces: {
    http: {
      method: 'put',
      path: '/api/extensions/{id}/run-approval',
      audience: 'person',
      callerBar: 'person',
      personCopy: APPROVAL_BAR,
      callerFacts: POWER_HOLD_FACTS,
      stepUp: { kind: 'hold' },
      bodyMustMatchPath: true,
      inputRefusal: {
        detail: 'Send the path and version of the extension you were shown.',
        fields: { id: 'Use an extension id in lowercase, like my-extension.' },
      },
    },
  },
  invoke: async (deps, input) => {
    const ready = await readyExtensionPersonDeps(deps);
    const { manager, broadcastReloaded } = ready;
    const { id, expectedDigest } = input;
    try {
      await approvable(manager, input);
      const extension = await manager.approveToRun(id, { expectedDigest });
      if (!extension) throw runRefusals.refuse('APPROVE_NOT_INSTALLED');
      const { name } = extension.manifest;
      await recordAllowed(ready, { id, name }, `Allowed ${name} to run code inside DorkOS`);
      // The server half is live now, so every open window picks up what it adds.
      broadcastReloaded([id]);
      // The one-time "Next time, trust everything from <source>?" (spec `flow-multiproject`
      // §9.3, V9). Returned to the app that answered and never stored, so it shows once.
      const source = manager.trustOfferFor(id);
      return { extension: { ...extension }, ...(source ? { trustOffer: { source } } : {}) };
    } catch (error) {
      if (error instanceof ApprovalRefusedError) {
        // A fixed sentence per case, never the error's own text (it can name files).
        logger.warn(`[Extensions] Approval of ${id} refused`, error);
        throw error.reason === 'stale'
          ? runRefusals.refuse('APPROVE_CHANGED')
          : unpinnable(error.message);
      }
      throw failedToApprove(id, error);
    }
  },
});

const setRefusals = ownRefusals({
  ...POWER_HOLD_REFUSALS,
  APPROVE_SET_FROM_AWAY: {
    status: 403,
    code: 'forbidden',
    detail: 'From another device, allow each extension on its own.',
    when: 'several at once from another device',
  },
  APPROVE_SET_TOO_MANY: {
    status: 409,
    code: 'conflict',
    detail: `More than ${APPROVAL_SET_MAX_MEMBERS} are waiting. Allow them one at a time.`,
    when: 'too many are waiting to allow at once',
  },
  APPROVE_SET_CHANGED: {
    status: 412,
    code: 'precondition_failed',
    detail: 'These extensions changed since you saw them. Nothing was turned on.',
    when: 'the set, or a member’s files or permissions, changed since the card',
  },
  APPROVE_SET_FAILED: {
    status: 500,
    code: 'internal_error',
    detail: 'Couldn’t allow the set. Try again.',
    when: 'the set could not be allowed; try again',
  },
});

/** The refusal that names the member and plugin the request sent, as the set's check words it. */
const NOT_IN_SET = 'APPROVE_SET_NOT_INSTALLED_BY';
const NotInSetSchema = z.object({ notInSet: z.string().min(1).max(4000) });

/** Read that refusal back for the mount (`httpErrors.rebuilds`). */
function notInSet(payload: unknown): RebuiltRefusal | undefined {
  const read = NotInSetSchema.safeParse(payload);
  return read.success ? { status: 409, code: 'conflict', detail: read.data.notInSet } : undefined;
}

/** A set refused before anything ran, as its refusal. */
function setRefused({ code, error }: ApprovalSetRefusal): CapabilityToolError {
  if (code === STALE_SET_CODE) return setRefusals.refuse('APPROVE_SET_CHANGED');
  if (code === TOO_MANY_IN_SET_CODE) return setRefusals.refuse('APPROVE_SET_TOO_MANY');
  return new CapabilityToolError({ code: NOT_IN_SET, error, notInSet: error });
}

/** What allowing one set does, as the hold binds it: the request, and each member on disk now. */
function setEffect(manager: ExtensionManager, request: ApproveExtensionSetRequest) {
  return {
    effect: 'extension-approve-set',
    snapshot: {
      request,
      members: request.members.map(({ id }) => {
        const current = manager.get(id);
        return current
          ? {
              id,
              path: current.path,
              manifest: current.manifest,
              digest: current.currentDigest ?? null,
            }
          : null;
      }),
    },
  };
}

/** A failure DorkOS did not expect: logged, and answered with the hand route's sentence. */
function failedToApproveSet(error: unknown): CapabilityToolError {
  if (error instanceof CapabilityToolError) return error;
  logger.error('[Extensions] Failed to approve an extension set', error);
  return setRefusals.refuse('APPROVE_SET_FAILED');
}

/** `extensions.approve_set`: "Allow all" for one plugin's waiting extensions. */
const approveSetCapability = defineCapability({
  id: 'extensions.approve_set',
  title: 'Allow every waiting extension a plugin installed',
  description:
    'Derives the plugin’s waiting members from DorkOS’s own records and refuses unless the ' +
    'request names exactly those, and unless `setHash` (over each member’s id, version, digest ' +
    'and permission set) matches. Only after every check passes is each member approved, one at ' +
    'a time with its own digest and its own Activity entry; nothing is stored about the group. A ' +
    'member that fails is reported in `results`, and the rest go on. It waits until the person ' +
    'confirms it’s them (`428`), as allowing one does. Only a person.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: ApproveExtensionSetRequestSchema,
  output: z.object({
    results: z.array(ApprovalSetResultSchema),
    allAllowed: z.boolean().describe('True only when every member was allowed.'),
  }),
  httpErrors: {
    ...setRefusals.httpErrors,
    409: {
      ...setRefusals.httpErrors[409],
      description:
        '`conflict`, nothing was turned on: a member was not installed by this plugin, or too many wait.',
      rebuilds: { [NOT_IN_SET]: notInSet },
    },
  },
  stepUpHold: {
    action: 'extension.grant',
    readsRequest: true,
    when: async (input, deps, { request }) => {
      const { manager } = await readyExtensionPersonDeps(deps);
      try {
        const checked = await checkExtensionSetApproval(manager, input);
        if (!checked.ok) throw setRefused(checked);
      } catch (error) {
        throw failedToApproveSet(error);
      }
      // The network may only deny, so it hears where to answer before any batch rule.
      if (request?.fromNetwork !== false) throw setRefusals.refuse('EXTENSION_YES_FROM_NETWORK');
      if (input.members.length > 1 && request.callerFacts?.atThisComputer !== true) {
        throw setRefusals.refuse('APPROVE_SET_FROM_AWAY');
      }
      return allowingIsHeld(request, setRefusals.refuse);
    },
    statement: (deps, input) => {
      const { manager } = extensionPersonDepsOf(deps);
      const current = () => setEffect(manager, input);
      const worked = current();
      return {
        target: input.plugin,
        input: worked,
        reason: `Allow mini apps from ${input.plugin}.`,
        boundTo: { worked, current },
      };
    },
  },
  surfaces: {
    http: {
      method: 'post',
      path: '/api/extensions/approve-set',
      audience: 'person',
      callerBar: 'person',
      personCopy: APPROVAL_BAR,
      callerFacts: POWER_HOLD_FACTS,
      stepUp: { kind: 'hold' },
      inputRefusal: { detail: 'Send the plugin and the extensions you were shown.' },
    },
  },
  invoke: async (deps, input) => {
    const ready = await readyExtensionPersonDeps(deps);
    try {
      // Each member's Activity entry is written the moment it is allowed, so nothing that runs
      // is ever missing from the record.
      const outcome = await approveExtensionSet(ready.manager, input, ({ id, name }) =>
        recordAllowed(
          ready,
          { id, name },
          `Allowed ${name} to run code inside DorkOS, with ${input.plugin}`
        )
      );
      if (!outcome.ok) throw setRefused(outcome);
      const allowed = outcome.results.filter((result) => result.ok);
      if (allowed.length > 0) ready.broadcastReloaded(allowed.map(({ id }) => id));
      return { results: outcome.results, allAllowed: outcome.allAllowed };
    } catch (error) {
      throw failedToApproveSet(error);
    }
  },
});

/** A person's yes to a mini app's code, served on `/api/extensions` by the mount. */
export const extensionApproveCapabilities = [approveRunCapability, approveSetCapability] as const;

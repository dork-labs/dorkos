/**
 * A person's switches for one mini app, served by the capability mount on
 * `/api/extensions/{id}` (DOR-4978, once hand routes):
 *
 * | Capability                       | Path                                        |
 * | -------------------------------- | ------------------------------------------- |
 * | `extensions.enable_extension`    | `PUT /api/extensions/{id}/enabled`          |
 * | `extensions.disable_extension`   | `DELETE /api/extensions/{id}/enabled`       |
 * | `extensions.revoke_run_approval` | `DELETE /api/extensions/{id}/run-approval`  |
 * | `extensions.move_out`            | `POST /api/extensions/{id}/move-out`        |
 *
 * All four are behind the person bar on every door (`http.callerBar: 'person'`),
 * the one the hand routes ran, in their words: the first three write the
 * `operator-only` `extensions` settings, and an agent could otherwise move code
 * it wrote wherever it liked. Turning one off and taking a yes back are barred
 * too, though they only stop code: `operator-only` is a rule about paths, never
 * about values. No MCP surface, and no network mode: a sign-in on the network is
 * refused, as the network level's refused-route list always did.
 *
 * Turning one ON also waits for "Confirm it's you" (DOR-4355), through the hand
 * route's own helper (`http.stepUp`, kind `setting`: `runFrontDoorWrite`), as
 * `PATCH /api/config` holds the same setting. It is held whatever the id names:
 * whether that extension exists is answered once the person confirmed.
 *
 * Every refusal is the hand route's own sentence ({@link ownRefusals}); the id it
 * names is the one the input schema accepted. Activity names the person, as the
 * hand routes did for any caller with no agent header: the bar lets no agent
 * through, and with login off a program with a key reads as the person here.
 *
 * @module services/extensions/http-capabilities/extension-switch-capabilities
 */
import { z } from 'zod';
import type { HttpInputRefusal } from '@dorkos/shared/capabilities';
import { ExtensionListItemSchema } from '@dorkos/shared/extension-list-schemas';

import {
  CapabilityToolError,
  defineCapability,
  ownRefusals,
} from '../../core/capabilities/capability-definition.js';
import { personActivityActor } from '../../record/activity/activity-actor.js';
import { logger } from '../../../lib/logger.js';
import { MoveExtensionError, moveExtensionOut } from '../step-up/move-extension-out.js';
import { currentStepUpExtensionRisks } from '../step-up/step-up-extension-risk.js';
import {
  APPROVAL_BAR,
  EXTENSION_TOGGLE_BAR,
  MOVE_BAR,
  SAFE_EXT_ID,
} from './extension-door-words.js';
import { readyExtensionPersonDeps } from './extension-person-capabilities.js';

/** Why these need no permission area. */
const AREA_NOTE =
  'a person’s own mini app switches; agents build and reload mini apps with their own tools';

/** What a bad id answers, as the hand routes said it. */
const BAD_ID: HttpInputRefusal = {
  detail: 'Use an extension id in lowercase, like my-extension.',
};

/** The extension a path names. */
const input = z.object({ id: z.string().regex(SAFE_EXT_ID).describe('The extension’s id.') });

/** What turning one on or off answers. */
const ToggledSchema = z.object({ extension: ExtensionListItemSchema, reloadRequired: z.boolean() });

const enableRefusals = ownRefusals({
  EXTENSION_CANNOT_TURN_ON: {
    status: 404,
    code: 'not_found',
    detail: 'No extension named {id} can be turned on.',
    when: 'no extension by that id is installed, or it can’t run on this DorkOS',
  },
  EXTENSION_TURN_ON_FAILED: {
    status: 500,
    code: 'internal_error',
    detail: 'Couldn’t turn the extension on. Try again.',
    when: 'it could not be turned on; try again',
  },
});

/** `extensions.enable_extension`: turn one on, once the owner confirmed it. */
const enableExtensionCapability = defineCapability({
  id: 'extensions.enable_extension',
  title: 'Turn an extension on',
  description:
    'Compiles it and turns it on in every open window at once, and records it in Activity. It ' +
    'waits until the owner confirms it’s them. Code nobody allowed still doesn’t run. Only a person.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input,
  output: ToggledSchema,
  httpErrors: enableRefusals.httpErrors,
  stepUpHold: {
    action: 'extensions.enable',
    statement: async (deps, { id }) => {
      // On `/invoke` nothing waited for the first extension scan yet; the path's own gate did.
      await readyExtensionPersonDeps(deps);
      return { target: id, input: {}, reason: `Turn on the extension ${id}.` };
    },
  },
  surfaces: {
    http: {
      method: 'put',
      path: '/api/extensions/{id}/enabled',
      audience: 'person',
      callerBar: 'person',
      personCopy: EXTENSION_TOGGLE_BAR,
      inputRefusal: BAD_ID,
      stepUp: { kind: 'setting', subject: 'which extensions run' },
    },
  },
  invoke: async (deps, { id }) => {
    const ready = await readyExtensionPersonDeps(deps);
    // Named as the gate-bypass scan looks for it: this call turns code back on.
    const { manager: extensionManager, activity, broadcastReloaded } = ready;
    try {
      const result = await extensionManager.enable(id);
      if (!result) throw enableRefusals.refuse('EXTENSION_CANNOT_TURN_ON');
      const { name } = result.extension.manifest;
      await activity?.emit({
        ...personActivityActor(),
        category: 'config',
        eventType: 'config.extension_installed',
        resourceType: 'extension',
        resourceId: id,
        resourceLabel: name,
        summary: `Installed extension ${name}`,
      });
      // The bundle is compiled already, so open windows load it without a page reload.
      broadcastReloaded([id]);
      return { ...result, extension: { ...result.extension } };
    } catch (error) {
      if (error instanceof CapabilityToolError) throw error;
      logger.error(`[Extensions] Failed to enable ${id}`, error);
      throw enableRefusals.refuse('EXTENSION_TURN_ON_FAILED');
    }
  },
});

const disableRefusals = ownRefusals({
  EXTENSION_NOT_FOUND: {
    status: 404,
    code: 'not_found',
    detail: 'No extension named {id} is installed.',
    when: 'no extension by that id is installed',
  },
  EXTENSION_REQUIRED: {
    status: 409,
    code: 'conflict',
    detail: '{id} is required, so it stays on.',
    when: 'the extension ships with DorkOS and is required, so it stays on',
  },
  EXTENSION_TURN_OFF_FAILED: {
    status: 500,
    code: 'internal_error',
    detail: 'Couldn’t turn the extension off. Try again.',
    when: 'it could not be turned off; try again',
  },
});

/** `extensions.disable_extension`: turn one off, at once. */
const disableExtensionCapability = defineCapability({
  id: 'extensions.disable_extension',
  title: 'Turn an extension off',
  description:
    'Turns it off in every open window at once, and records it in Activity. An extension that ' +
    'ships with DorkOS and is required stays on. Only a person.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input,
  output: ToggledSchema,
  httpErrors: disableRefusals.httpErrors,
  surfaces: {
    http: {
      method: 'delete',
      path: '/api/extensions/{id}/enabled',
      audience: 'person',
      callerBar: 'person',
      personCopy: EXTENSION_TOGGLE_BAR,
      inputRefusal: BAD_ID,
    },
  },
  invoke: async (deps, { id }) => {
    const ready = await readyExtensionPersonDeps(deps);
    const { manager: extensionManager, activity, broadcastReloaded } = ready;
    try {
      const result = await extensionManager.disable(id);
      // Null for two reasons: nothing by that id, or a required one that is there and stays on.
      if (!result) {
        throw disableRefusals.refuse(
          extensionManager.get(id) ? 'EXTENSION_REQUIRED' : 'EXTENSION_NOT_FOUND'
        );
      }
      const { name } = result.extension.manifest;
      await activity?.emit({
        ...personActivityActor(),
        category: 'config',
        eventType: 'config.extension_removed',
        resourceType: 'extension',
        resourceId: id,
        resourceLabel: name,
        summary: `Removed extension ${name}`,
      });
      // Open windows put its contributions away in place, without a page reload.
      broadcastReloaded([id]);
      return { ...result, extension: { ...result.extension } };
    } catch (error) {
      if (error instanceof CapabilityToolError) throw error;
      logger.error(`[Extensions] Failed to disable ${id}`, error);
      throw disableRefusals.refuse('EXTENSION_TURN_OFF_FAILED');
    }
  },
});

const revokeRefusals = ownRefusals({
  EXTENSION_NOT_FOUND: {
    status: 404,
    code: 'not_found',
    detail: 'No extension named {id} is installed.',
    when: 'no extension by that id is installed',
  },
  EXTENSION_IS_CORE: {
    status: 409,
    code: 'conflict',
    detail: '{id} ships with DorkOS. Turn it off instead.',
    when: 'the extension ships with DorkOS; turn it off instead',
  },
  EXTENSION_STOP_FAILED: {
    status: 500,
    code: 'internal_error',
    detail: 'Couldn’t stop the extension. Try again.',
    when: 'it could not be stopped; try again',
  },
});

/** `extensions.revoke_run_approval`: take back the yes to run its code. */
const revokeRunApprovalCapability = defineCapability({
  id: 'extensions.revoke_run_approval',
  title: 'Take back the yes to run an extension’s code',
  description:
    'Withdraws the approval `PUT` gave and stops its server code at once, in every open window. ' +
    'Recorded in Activity. Only a person.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input,
  output: z.object({ extension: ExtensionListItemSchema }),
  httpErrors: revokeRefusals.httpErrors,
  surfaces: {
    http: {
      method: 'delete',
      path: '/api/extensions/{id}/run-approval',
      audience: 'person',
      callerBar: 'person',
      personCopy: APPROVAL_BAR,
      inputRefusal: BAD_ID,
    },
  },
  invoke: async (deps, { id }) => {
    const { manager, activity, broadcastReloaded } = await readyExtensionPersonDeps(deps);
    try {
      const record = manager.get(id);
      if (!record) throw revokeRefusals.refuse('EXTENSION_NOT_FOUND');
      if (record.origin === 'core') throw revokeRefusals.refuse('EXTENSION_IS_CORE');
      const extension = await manager.revokeRunApproval(id);
      if (!extension) throw revokeRefusals.refuse('EXTENSION_NOT_FOUND');
      const { name } = extension.manifest;
      await activity?.emit({
        ...personActivityActor(),
        category: 'config',
        eventType: 'config.extension_updated',
        resourceType: 'extension',
        resourceId: id,
        resourceLabel: name,
        summary: `Stopped ${name} from running code inside DorkOS`,
      });
      broadcastReloaded([id]);
      return { extension: { ...extension } };
    } catch (error) {
      if (error instanceof CapabilityToolError) throw error;
      logger.error(`[Extensions] Failed to revoke approval for ${id}`, error);
      throw revokeRefusals.refuse('EXTENSION_STOP_FAILED');
    }
  },
});

const moveRefusals = ownRefusals({
  MOVE_NOT_IN_AGENT_FOLDER: {
    status: 409,
    code: 'conflict',
    detail: 'This mini app isn’t in an agent’s folder.',
    when: 'it is not in an agent’s folder',
  },
  MOVE_CAME_WITH_PLUGIN: {
    status: 409,
    code: 'conflict',
    detail: 'This mini app came with a plugin, so it can’t be moved.',
    when: 'a plugin or a dev link brought it, or it ships with DorkOS',
  },
  MOVE_NOT_MOVABLE: {
    status: 409,
    code: 'conflict',
    detail: 'This mini app can’t be moved from where it is.',
    when: 'its folder is not one DorkOS can move',
  },
  MOVE_HAS_LINK: {
    status: 409,
    code: 'conflict',
    detail: 'Its folder holds a link, so it can’t be moved safely.',
    when: 'its folder holds a link',
  },
  MOVE_NAME_TAKEN: {
    status: 409,
    code: 'conflict',
    detail: 'A mini app with this name is already in DorkOS’s folder.',
    when: 'a mini app by that name is already in DorkOS’s folder',
  },
  MOVE_CHANGED: {
    status: 409,
    code: 'conflict',
    detail: 'It changed while it was being moved. Nothing moved.',
    when: 'it changed while it was being moved',
  },
  MOVE_FAILED: {
    status: 500,
    code: 'internal_error',
    detail: 'That didn’t work. Nothing moved.',
    when: 'the move failed',
  },
});

/** Which refusal each failed move answers: a fixed sentence per case, never the error's own text. */
const MOVE_ERROR_REFUSALS = {
  'not-movable': 'MOVE_NOT_MOVABLE',
  'has-link': 'MOVE_HAS_LINK',
  exists: 'MOVE_NAME_TAKEN',
  'changed-while-moving': 'MOVE_CHANGED',
} as const satisfies Record<MoveExtensionError['code'], string>;

/** `extensions.move_out`: move one out of an agent's folder into DorkOS's own. */
const moveOutCapability = defineCapability({
  id: 'extensions.move_out',
  title: 'Move a mini app out of an agent’s folder',
  description:
    'Copies a mini app that keeps "Confirm it’s you" off because it sits in an agent’s folder ' +
    'into DorkOS’s own folder, checks the copy, and removes the original. The moved copy is not ' +
    'trusted again: it waits for a person’s yes. One that came with a plugin or a dev link, or ' +
    'ships with DorkOS, stays where it is. Recorded in Activity. Only a person.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input,
  output: z.object({
    ok: z.literal(true),
    movedTo: z.string().describe('The folder it now lives in.'),
  }),
  httpErrors: moveRefusals.httpErrors,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/extensions/{id}/move-out',
      audience: 'person',
      callerBar: 'person',
      personCopy: MOVE_BAR,
      inputRefusal: BAD_ID,
    },
  },
  invoke: async (deps, { id }) => {
    const { manager, activity, broadcastReloaded, dorkHome } = await readyExtensionPersonDeps(deps);
    try {
      const risk = currentStepUpExtensionRisks().find((entry) => entry.id === id);
      const record = manager.listRecords().find((entry) => entry.id === id);
      if (!record || risk?.reason !== 'agent-folder') {
        throw moveRefusals.refuse('MOVE_NOT_IN_AGENT_FOLDER');
      }
      // A plugin's or a dev link's copy lives where its plugin put it.
      if (record.sourcePlugin || record.devLink || record.origin === 'core') {
        throw moveRefusals.refuse('MOVE_CAME_WITH_PLUGIN');
      }
      if (!dorkHome) throw new Error('The extensions folder is unavailable.');
      const movedTo = await moveExtensionOut(record.realPath ?? record.path, id, dorkHome);
      await manager.reload();
      const { name } = record.manifest;
      await activity?.emit({
        ...personActivityActor(),
        category: 'config',
        eventType: 'config.extension_moved',
        resourceType: 'extension',
        resourceId: id,
        resourceLabel: name,
        summary: `Moved ${name} out of ${risk.agentName ?? 'an agent'}’s folder`,
      });
      broadcastReloaded([id]);
      return { ok: true as const, movedTo };
    } catch (error) {
      if (error instanceof CapabilityToolError) throw error;
      if (error instanceof MoveExtensionError) {
        throw moveRefusals.refuse(MOVE_ERROR_REFUSALS[error.code]);
      }
      // The error's name only: its message can hold a folder's path.
      logger.error('[Extensions] A move out of an agent’s folder failed', {
        id,
        error: (error as Error).name,
      });
      throw moveRefusals.refuse('MOVE_FAILED');
    }
  },
});

/** A person's switches for one mini app, served on `/api/extensions/{id}` by the mount. */
export const extensionSwitchCapabilities = [
  enableExtensionCapability,
  disableExtensionCapability,
  revokeRunApprovalCapability,
  moveOutCapability,
] as const;

/**
 * `extensions.set_project_settings`: a mini app's settings for one project, changed from its own
 * page (`api.projectSettings.set`, spec `flow-multiproject` §7.10), as the capability mount serves
 * it on `PUT /api/extensions/{id}/project-settings` (DOR-4978, once a hand route).
 *
 * The only writer of those settings beside a person's "Yes" to an offer: an autonomy dial lives
 * here, so the mini app's server half can read them and never write them. Behind the person bar on
 * every door, with no MCP tool. The bar cannot tell a person's click from an approved mini app's
 * own page code, which shares the app's origin, so a write is recorded as from the mini app's page.
 *
 * At this computer it saves at once. From another device it waits on "Confirm it's you", bound to
 * the mini app's manifest, the project and the value; a sign-in on the network is refused, by the
 * network level's refused-route list and again here.
 *
 * @module services/extensions/http-capabilities/extension-project-settings-capability
 */
import { z } from 'zod';
import type { PersonBarCopy } from '@dorkos/shared/capabilities';
import { PutProjectSettingsRequestSchema } from '@dorkos/shared/extension-decision-schemas';

import {
  CapabilityToolError,
  defineCapability,
  ownRefusals,
  sealHeldState,
} from '../../core/capabilities/capability-definition.js';
import type { RebuiltRefusal } from '../../core/capabilities/declarations/refusal-sentences.js';
import { logger } from '../../../lib/logger.js';
import type { ExtensionManager } from '../extension-manager.js';
import { extensionSettingsHash } from '../inbox/extension-step-up-view.js';
import { ProjectSettingsError, projectSettingsStore } from '../inbox/extension-project-settings.js';
import { recordSettingsChange } from '../inbox/settings-change-record.js';
import { SAFE_EXT_ID } from './extension-door-words.js';
import {
  readyExtensionPersonDeps,
  type ExtensionPersonDeps,
} from './extension-person-capabilities.js';
import {
  POWER_HOLD_FACTS,
  POWER_HOLD_REFUSALS,
  settingsChangeIsHeld,
} from './extension-power-hold.js';

/** What the person bar says when it refuses. */
const SETTINGS_BAR = {
  code: 'person_only',
  subject: "an extension's project settings",
  agent: 'DorkOS changed nothing. Only a person can change these settings, in DorkOS.',
} as const satisfies PersonBarCopy;

const refusals = ownRefusals({
  ...POWER_HOLD_REFUSALS,
  PROJECT_SETTINGS_NOT_JSON: {
    status: 400,
    code: 'invalid_request',
    detail: 'Send project settings as plain JSON.',
    when: 'the value is not JSON',
  },
  PROJECT_SETTINGS_NO_EXTENSION: {
    status: 404,
    code: 'not_found',
    detail: 'No extension named {id}.',
    when: 'no such extension',
  },
  PROJECT_SETTINGS_PROJECT_GONE: {
    status: 404,
    code: 'not_found',
    detail: 'That project is no longer available.',
    when: 'the project went away meanwhile',
  },
  PROJECT_SETTINGS_TOO_LARGE: {
    status: 413,
    code: 'request_too_large',
    detail: 'Keep project settings under 16 KB.',
    when: 'the value is larger than 16 KB',
  },
  PROJECT_SETTINGS_SAVE_FAILED: {
    status: 500,
    code: 'internal_error',
    detail: 'Couldn’t save project settings. Try again.',
    when: 'the settings could not be saved; try again',
  },
});

/** The refusal that names the mini app as its own manifest does. */
const NOT_SET_UP = 'PROJECT_SETTINGS_NOT_SET_UP';
const NotSetUpSchema = z.object({ appName: z.string().min(1) });

/** Read that refusal back for the mount (`httpErrors.rebuilds`). */
function notSetUp(payload: unknown): RebuiltRefusal | undefined {
  const read = NotSetUpSchema.safeParse(payload);
  if (!read.success) return undefined;
  return {
    status: 404,
    code: 'not_found',
    detail: `${read.data.appName} is not set up in that project.`,
  };
}

/** A failure DorkOS did not expect: logged, and answered with the hand route's sentence. */
function failed(error: unknown): CapabilityToolError {
  if (error instanceof CapabilityToolError) return error;
  logger.error('[Extensions] Failed to write project settings', error);
  return refusals.refuse('PROJECT_SETTINGS_SAVE_FAILED');
}

/**
 * The project the settings are for, once this mini app is set up in it.
 *
 * @param deps - The extension doors' deps.
 * @param id - The mini app.
 * @param folder - Any folder inside the project.
 */
async function projectFor(deps: ExtensionPersonDeps, id: string, folder: string) {
  const record = deps.manager.get(id);
  if (!record) throw refusals.refuse('PROJECT_SETTINGS_NO_EXTENSION');
  if (!deps.resolveProject) throw new Error('The project lookup is unavailable.');
  const resolved = await deps.resolveProject(folder, id);
  const known = resolved && resolved !== 'outside' ? await projectsOf(deps, id) : [];
  if (!resolved || resolved === 'outside' || !known.some(({ root }) => root === resolved.root)) {
    const appName = record.manifest.name;
    throw new CapabilityToolError({
      code: NOT_SET_UP,
      error: `${appName} is not set up in that project.`,
      appName,
    });
  }
  return { record, root: resolved.root, name: resolved.name };
}

/**
 * The project a confirmed change was held for, while this mini app is still set up in it. The
 * folder is not looked up again: the person confirmed that project, whatever the folder is now.
 *
 * @param deps - The extension doors' deps.
 * @param id - The mini app.
 * @param heldState - The sealed root of the project the sheet was built from.
 */
async function confirmedProject(deps: ExtensionPersonDeps, id: string, heldState: string) {
  const record = deps.manager.get(id);
  const project = (await projectsOf(deps, id)).find(
    ({ root }) => sealHeldState(root) === heldState
  );
  if (!record || !project) throw refusals.refuse('PROJECT_SETTINGS_PROJECT_GONE');
  return { record, root: project.root, name: project.name };
}

/** The projects that hold a copy of this mini app, or that it reported. */
const projectsOf = async (deps: ExtensionPersonDeps, id: string) =>
  (await deps.projectsOf?.(id)) ?? [];

/** Everything one change does, as the hold binds it, read from the server's own records. */
function settingsEffect(manager: ExtensionManager, id: string, root: string, value: unknown) {
  return {
    t: 'dorkos.extension-settings.step-up.v1',
    extensionId: id,
    manifest: manager.get(id)?.manifest ?? null,
    project: root,
    value,
  };
}

/** `extensions.set_project_settings`: change a mini app's settings for one project. */
export const setProjectSettingsCapability = defineCapability({
  id: 'extensions.set_project_settings',
  title: 'Change a mini app’s settings for one project',
  description:
    'What `api.projectSettings.set()` calls: the only writer of a mini app’s per-project ' +
    'settings, which its server half can read and never write. The project must hold a copy of ' +
    'the mini app or have been reported by it. The value is any JSON, at most 16 KB. Recorded as ' +
    'written from the mini app’s page, with an Activity entry. From another device it waits ' +
    'until the person confirms it’s them (`428`). Only a person.',
  tier: 'act',
  area: null,
  areaNote: 'a person’s own settings for a mini app, which no agent may change',
  input: z
    .object({
      id: z.string().regex(SAFE_EXT_ID).describe('The extension’s id.'),
      project: PutProjectSettingsRequestSchema.shape.project.describe(
        'Any folder inside the project.'
      ),
      value: PutProjectSettingsRequestSchema.shape.value.describe('Any JSON, at most 16 KB.'),
    })
    .refine(({ value }) => value !== undefined),
  output: z.null(),
  httpErrors: {
    ...refusals.httpErrors,
    404: {
      ...refusals.httpErrors[404],
      description:
        '`not_found`: no such extension, it is not set up in that project, or the project went away.',
      rebuilds: { [NOT_SET_UP]: notSetUp },
    },
  },
  stepUpHold: {
    action: 'extension.settings-change',
    readsRequest: true,
    when: async ({ id, project }, deps, { request }) => {
      const ready = await readyExtensionPersonDeps(deps);
      try {
        return settingsChangeIsHeld(request, refusals.refuse);
      } catch (refused) {
        // A project it is not set up in is said first. A call that goes on hears it from the
        // statement or the handler, so a confirm can still say the project went away meanwhile.
        try {
          await projectFor(ready, id, project);
        } catch (error) {
          throw failed(error);
        }
        throw refused;
      }
    },
    statement: async (deps, { id, project, value }) => {
      const ready = await readyExtensionPersonDeps(deps);
      try {
        const { root } = await projectFor(ready, id, project);
        const current = () => settingsEffect(ready.manager, id, root, value);
        const snapshot = current();
        return {
          target: id,
          input: { snapshot, project, value },
          reason: 'Change this mini app’s project settings.',
          notes: [JSON.stringify(value)],
          boundTo: {
            worked: snapshot,
            current,
            // The same code an offer for these settings shows (`extension-step-up-view.ts`).
            shownHash: extensionSettingsHash(id, project, value),
          },
          // The confirm saves to this project, once it still has the mini app.
          heldState: root,
        };
      } catch (error) {
        throw failed(error);
      }
    },
  },
  surfaces: {
    http: {
      method: 'put',
      path: '/api/extensions/{id}/project-settings',
      success: 204,
      audience: 'person',
      callerBar: 'person',
      personCopy: SETTINGS_BAR,
      callerFacts: POWER_HOLD_FACTS,
      stepUp: { kind: 'hold' },
      inputRefusal: {
        detail: 'Send { project, value }.',
        fields: { id: 'Use a valid extension ID.' },
      },
    },
  },
  invoke: async (deps, { id, project, value }, { heldState }) => {
    const ready = await readyExtensionPersonDeps(deps);
    try {
      const { record, root, name } =
        heldState === undefined
          ? await projectFor(ready, id, project)
          : await confirmedProject(ready, id, heldState);
      if (!ready.dorkHome) throw new Error('The extension stores are unavailable.');
      await projectSettingsStore(ready.dorkHome).write(id, root, value, 'extension-page');
      await recordSettingsChange(ready.activity, ready.personActor(), {
        extensionId: id,
        extensionName: record.manifest.name,
        projectName: name,
      });
      return null;
    } catch (error) {
      if (error instanceof ProjectSettingsError) {
        throw refusals.refuse(
          error.code === 'too_large' ? 'PROJECT_SETTINGS_TOO_LARGE' : 'PROJECT_SETTINGS_NOT_JSON'
        );
      }
      throw failed(error);
    }
  },
});

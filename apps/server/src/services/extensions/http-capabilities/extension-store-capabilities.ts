/**
 * One mini app's own reads, and starting its server half, served by the
 * capability mount on `/api/extensions` (DOR-4978):
 *
 * | Capability                          | Path                                          |
 * | ----------------------------------- | --------------------------------------------- |
 * | `extensions.list_secrets`           | `GET /api/extensions/{id}/secrets`            |
 * | `extensions.list_settings`          | `GET /api/extensions/{id}/settings`           |
 * | `extensions.list_decisions`         | `GET /api/extensions/{id}/decisions`          |
 * | `extensions.get_project_settings`   | `GET /api/extensions/{id}/project-settings`   |
 * | `extensions.init_server`            | `POST /api/extensions/{id}/init-server`       |
 *
 * ## Who may: the hand routes' callers
 *
 * None of the five hand routes asked who was calling, so none is person-only: the
 * Settings page, a mini app's own page and an agent reach them as before, now also
 * through `dorkos call`, and get no MCP tool for them. No permission area.
 *
 * - **Secrets stay write-only.** The secrets list names each declared key and
 *   whether a value is saved, never a value: it reads only `has`.
 * - **Starting a server half runs nothing a person has not allowed.** The yes to run
 *   an extension's code is checked inside `initializeServer`, the one place server
 *   code starts, whoever asks.
 *
 * A network sign-in reads the four lists as it did, and is refused a start before
 * the mount by the network level's refused-route list, as on the hand route. An agent
 * computer refuses its agents a start too (`HUB_OWNED_ACTIONS`), as its write list did. Every
 * refusal is a fixed sentence (`extension-door-words.ts`); a missing extension is
 * "No extension with that id is installed." where the hand routes named the id.
 *
 * The writes beside them stay hand routes (`routes/extensions*.ts`): each is bound
 * to the extension that makes it (`extension-write-binding.ts`), a bar the mount
 * does not have, and saving a secret keeps its value out of the held input.
 *
 * @module services/extensions/http-capabilities/extension-store-capabilities
 */
import { z } from 'zod';
import {
  ListExtensionDecisionsResponseSchema,
  ProjectSettingsQuerySchema,
  ProjectSettingsResponseSchema,
} from '@dorkos/shared/extension-decision-schemas';

import {
  CapabilityToolError,
  defineCapability,
} from '../../core/capabilities/capability-definition.js';
import { logger } from '../../../lib/logger.js';
import { ExtensionSecretStore } from '../../../lib/secret-store/extension-secrets.js';
import { ExtensionSettingsStore } from '../settings/extension-settings.js';
import { getExtensionInbox } from '../inbox/extension-inbox.js';
import { projectSettingsStore } from '../inbox/extension-project-settings.js';
import { SAFE_EXT_ID } from './extension-door-words.js';
import {
  readyExtensionPersonDeps,
  type ExtensionPersonDeps,
} from './extension-person-capabilities.js';

/** Why these need no permission area. */
const AREA_NOTE =
  'one mini app’s own settings, decisions and server half, as its hand routes served them';

/** The sentence a bad id answers on the secrets, settings and start doors. */
const LOWERCASE_ID = 'Use an extension id in lowercase, like my-extension.';

/** The sentence a bad id answers on the decisions and project-settings doors. */
const VALID_ID = 'Use a valid extension ID.';

/** The extension a path names. */
const extensionId = z.string().regex(SAFE_EXT_ID).describe('The extension’s id.');

/** A refusal from the fixed table (`EXTENSION_DOOR_TOOL_REFUSALS`). */
function refuse(code: string): never {
  throw new CapabilityToolError({ code, error: code });
}

/** A failure DorkOS did not expect: logged, and answered with its fixed sentence. */
function failed(code: string, what: string, error: unknown): never {
  if (error instanceof CapabilityToolError) throw error;
  logger.error(`[Extensions] Failed to ${what}`, error);
  refuse(code);
}

/** The data directory the stores live in, or a fault: the server always hands it over. */
function dorkHomeOf(deps: ExtensionPersonDeps): string {
  if (!deps.dorkHome) throw new Error('The extension stores are unavailable.');
  return deps.dorkHome;
}

const ExtensionSecretStatusSchema = z
  .object({
    key: z.string(),
    label: z.string(),
    description: z.string().optional(),
    required: z.boolean(),
    isSet: z.boolean().describe('Whether a value is saved. The value itself is never returned.'),
  })
  .openapi('ExtensionSecretStatus');

const SettingValueSchema = z.union([z.string(), z.number(), z.boolean()]);

const ExtensionSettingValueSchema = z
  .object({
    key: z.string(),
    type: z.enum(['text', 'number', 'boolean', 'select']),
    label: z.string(),
    description: z.string().optional(),
    placeholder: z.string().optional(),
    group: z.string().optional(),
    value: SettingValueSchema.nullable().describe(
      'The saved value, else the manifest’s default, else null.'
    ),
    isDefault: z.boolean().describe('True when nothing is saved for this key.'),
    options: z
      .array(z.object({ label: z.string(), value: z.union([z.string(), z.number()]) }))
      .optional(),
    min: z.number().optional(),
    max: z.number().optional(),
  })
  .openapi('ExtensionSettingValue');

/** `extensions.list_secrets`: the secrets a mini app declares, and whether each is set. */
const listSecretsCapability = defineCapability({
  id: 'extensions.list_secrets',
  title: 'List a mini app’s secrets and whether each is set',
  description:
    'The secrets the mini app’s manifest declares, in manifest order, each with whether a value ' +
    'is saved. Never returns a value.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({ id: extensionId }),
  output: z.array(ExtensionSecretStatusSchema),
  surfaces: {
    http: {
      method: 'get',
      path: '/api/extensions/{id}/secrets',
      inputRefusal: { detail: LOWERCASE_ID },
    },
  },
  invoke: async (deps, { id }) => {
    const ready = await readyExtensionPersonDeps(deps);
    const record = ready.manager.get(id);
    if (!record) refuse('EXTENSION_NOT_INSTALLED');
    try {
      const declared = record.manifest.serverCapabilities?.secrets ?? ([] as const);
      const store = new ExtensionSecretStore(id, dorkHomeOf(ready));
      return await Promise.all(
        declared.map(async (secret) => ({
          key: secret.key,
          label: secret.label,
          description: secret.description,
          required: secret.required ?? false,
          isSet: await store.has(secret.key),
        }))
      );
    } catch (error) {
      failed('EXTENSION_SECRETS_FAILED', `list secrets for ${id}`, error);
    }
  },
});

/** `extensions.list_settings`: the settings a mini app declares, with their values. */
const listSettingsCapability = defineCapability({
  id: 'extensions.list_settings',
  title: 'List a mini app’s settings with their values',
  description:
    'The settings the mini app’s manifest declares, in manifest order, each with its saved ' +
    'value or its default.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({ id: extensionId }),
  output: z.array(ExtensionSettingValueSchema),
  surfaces: {
    http: {
      method: 'get',
      path: '/api/extensions/{id}/settings',
      inputRefusal: { detail: LOWERCASE_ID },
    },
  },
  invoke: async (deps, { id }) => {
    const ready = await readyExtensionPersonDeps(deps);
    const record = ready.manager.get(id);
    if (!record) refuse('EXTENSION_NOT_INSTALLED');
    try {
      const declared = record.manifest.serverCapabilities?.settings ?? ([] as const);
      const stored = await new ExtensionSettingsStore(dorkHomeOf(ready), id).getAll();
      return declared.map((setting) => {
        const hasStored = setting.key in stored;
        return {
          key: setting.key,
          type: setting.type,
          label: setting.label,
          description: setting.description,
          placeholder: setting.placeholder,
          group: setting.group,
          value: hasStored ? stored[setting.key]! : (setting.default ?? null),
          isDefault: !hasStored,
          ...(setting.options && { options: setting.options }),
          ...(setting.min !== undefined && { min: setting.min }),
          ...(setting.max !== undefined && { max: setting.max }),
        };
      });
    } catch (error) {
      failed('EXTENSION_SETTINGS_FAILED', `list settings for ${id}`, error);
    }
  },
});

/** `extensions.list_decisions`: one mini app's open decisions, for its own pages. */
const listDecisionsCapability = defineCapability({
  id: 'extensions.list_decisions',
  title: 'List one mini app’s open decisions',
  description:
    'What `api.listDecisions()` calls: the open decisions this mini app raised, as the inbox ' +
    'shows them, oldest first. `offers` is always empty here.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({ id: extensionId }),
  output: ListExtensionDecisionsResponseSchema,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/extensions/{id}/decisions',
      inputRefusal: { detail: VALID_ID },
    },
  },
  invoke: async (deps, { id }) => {
    await readyExtensionPersonDeps(deps);
    const inbox = getExtensionInbox();
    if (!inbox) refuse('EXTENSION_INBOX_NOT_READY');
    return { decisions: inbox.listOpen(id), offers: [] };
  },
});

/** `extensions.get_project_settings`: a mini app's settings for one project. */
const getProjectSettingsCapability = defineCapability({
  id: 'extensions.get_project_settings',
  title: 'Read a mini app’s settings for one project',
  description:
    'What `api.projectSettings.get()` calls: the value a person stored for this mini app in the ' +
    'project `project` belongs to, or null. A folder outside the folders DorkOS may read is ' +
    'refused `403 outside_boundary`.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({
    id: extensionId,
    project: ProjectSettingsQuerySchema.shape.project.describe('Any folder inside the project.'),
  }),
  output: ProjectSettingsResponseSchema,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/extensions/{id}/project-settings',
      query: ['project'],
      // The hand route sent the issues with the query's sentence.
      inputRefusal: { detail: 'Send ?project=<folder>.', issues: true, fields: { id: VALID_ID } },
    },
  },
  invoke: async (deps, { id, project }) => {
    const ready = await readyExtensionPersonDeps(deps);
    try {
      if (!ready.resolveProject) throw new Error('The project lookup is unavailable.');
      const resolved = await ready.resolveProject(project, id);
      if (resolved === 'outside') refuse('EXTENSION_FOLDER_OUTSIDE');
      if (!resolved) return { value: null, updatedAt: null, updatedBy: null };
      const stored = await projectSettingsStore(dorkHomeOf(ready)).read(id, resolved.root);
      return {
        value: stored?.value ?? null,
        updatedAt: stored?.updatedAt ?? null,
        updatedBy: stored?.updatedBy ?? null,
      };
    } catch (error) {
      failed('EXTENSION_PROJECT_SETTINGS_FAILED', 'read project settings', error);
    }
  },
});

/** `extensions.init_server`: start a mini app's server half, if it is allowed to run. */
const initServerCapability = defineCapability({
  id: 'extensions.init_server',
  title: 'Start a mini app’s server half',
  description:
    'The app asks this for every mini app with a server half when a page loads. Asking again is ' +
    'not a restart: one already running from the same source is left alone. The yes to run code ' +
    'is checked here as everywhere server code starts.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({ id: extensionId }),
  output: z.object({ ok: z.literal(true) }),
  surfaces: {
    http: {
      method: 'post',
      path: '/api/extensions/{id}/init-server',
      inputRefusal: { detail: LOWERCASE_ID },
    },
  },
  invoke: async (deps, { id }) => {
    const { manager } = await readyExtensionPersonDeps(deps);
    if (!manager.get(id)) refuse('EXTENSION_NOT_INSTALLED');
    try {
      const result = await manager.initializeServer(id);
      if (!result.ok) {
        logger.warn(`[Extensions] ${id} did not start: ${result.error}`);
        refuse('EXTENSION_SERVER_DID_NOT_START');
      }
      return { ok: true as const };
    } catch (error) {
      failed('EXTENSION_INIT_FAILED', `init server for ${id}`, error);
    }
  },
});

/** One mini app's own reads and its server start, served on `/api/extensions` by the mount. */
export const extensionStoreCapabilities = [
  listSecretsCapability,
  listSettingsCapability,
  listDecisionsCapability,
  getProjectSettingsCapability,
  initServerCapability,
] as const;

/**
 * Saving and removing one mini app's secrets and settings, served by the capability mount on
 * `/api/extensions` (DOR-4978, once hand routes):
 *
 * | Capability                 | Path                                          |
 * | -------------------------- | --------------------------------------------- |
 * | `extensions.set_secret`    | `PUT /api/extensions/{id}/secrets/{key}`      |
 * | `extensions.remove_secret` | `DELETE /api/extensions/{id}/secrets/{key}`   |
 * | `extensions.set_setting`   | `PUT /api/extensions/{id}/settings/{key}`     |
 * | `extensions.reset_setting` | `DELETE /api/extensions/{id}/settings/{key}`  |
 *
 * **Bound to the mini app the path names** (the `mini-app` bar's `own-write` door,
 * `routes/mini-app-bar.ts`): a write stamped by another mini app is refused, and with login on it
 * needs the person's session or an agent DorkOS verified. Only its own path answers, never by id,
 * and there is no MCP tool. A sign-in on the network is refused before the mount, by the network
 * level's refused-route list.
 *
 * **Saving a secret waits for the owner**, unless a verified agent saves it (DOR-1801, DOR-4355).
 * An agent on a turn that read outside words, or one DorkOS can't name, is refused first.
 *
 * **The value goes to the store and nowhere else.** A held save binds and shows the key only.
 * Activity names the key, never the value, and a failure is logged without the error's words. A
 * setting's value is kept out of all of those too.
 *
 * @module services/extensions/http-capabilities/extension-store-write-capabilities
 */
import { z } from 'zod';

import {
  CapabilityToolError,
  defineCapability,
  ownRefusals,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import { logUnexpectedFailure } from '../../../lib/http/unexpected-failure.js';
import { ExtensionSecretStore } from '../../../lib/secret-store/extension-secrets.js';
import { ExtensionSettingsStore } from '../settings/extension-settings.js';
import { SAFE_EXT_ID } from './extension-door-words.js';
import {
  readyExtensionPersonDeps,
  type ExtensionPersonDeps,
} from './extension-person-capabilities.js';

/** Why these need no permission area. */
const AREA_NOTE = 'one mini app’s own secrets and settings, bound to that mini app';

const NOT_INSTALLED = {
  EXTENSION_STORE_NOT_FOUND: {
    status: 404,
    code: 'not_found',
    detail: 'No extension named {id} is installed.',
    when: 'no extension by that id is installed',
  },
} as const;

/** The input every one of these takes from its path. */
const pathInput = z.object({
  id: z.string().regex(SAFE_EXT_ID).describe('The extension’s id.'),
  key: z.string().describe('The key, as the mini app’s manifest declares it.'),
});

/** What each answers. */
const output = z.object({ ok: z.literal(true) });

/** The bar all four declare. */
const OWN_WRITE = {
  callerBar: 'mini-app',
  miniAppDoor: 'own-write',
} as const;

/** The data directory the stores live in, or a fault: the server always hands it over. */
function dorkHomeOf(deps: ExtensionPersonDeps): string {
  if (!deps.dorkHome) throw new Error('The extension stores are unavailable.');
  return deps.dorkHome;
}

/** Record one change to a mini app's store, naming who made it and the key, never a value. */
async function recordChange(
  deps: ExtensionPersonDeps,
  context: CapabilityHandlerContext,
  extension: { readonly id: string; readonly name: string },
  summary: string
): Promise<void> {
  if (!deps.actorFor) throw new Error('The activity actor is unavailable.');
  await deps.activity?.emit({
    ...deps.actorFor(context),
    category: 'config',
    eventType: 'config.extension_updated',
    resourceType: 'extension',
    resourceId: extension.id,
    resourceLabel: extension.name,
    summary,
  });
}

const setSecretRefusals = ownRefusals({
  ...NOT_INSTALLED,
  EXTENSION_SECRET_NOT_DECLARED: {
    status: 400,
    code: 'invalid_request',
    detail: '{id} doesn’t declare a secret named {key}.',
    when: 'the mini app declares no secret by that key',
  },
  EXTENSION_SECRET_MARKED_TURN: {
    status: 403,
    code: 'forbidden',
    detail:
      "This turn followed a message DorkOS can't vouch for, so it can't enter a secret. Ask a person to enter it.",
    when: 'an agent’s turn read words from outside the team',
  },
  EXTENSION_SECRET_UNKNOWN_AGENT: {
    status: 403,
    code: 'forbidden',
    detail:
      "DorkOS couldn't tell which agent sent this, so it can't enter a secret. Ask a person to enter it.",
    when: 'an agent DorkOS can’t name',
  },
  EXTENSION_SECRET_NOT_SAVED: {
    status: 500,
    code: 'internal_error',
    detail: 'Couldn’t save the secret. Try again.',
    when: 'the secret could not be saved; try again',
  },
});

/** The mini app, once it is installed and declares this secret. */
function declaringSecret({ manager }: ExtensionPersonDeps, id: string, key: string) {
  const record = manager.get(id);
  if (!record) throw setSecretRefusals.refuse('EXTENSION_STORE_NOT_FOUND');
  const declared = record.manifest.serverCapabilities?.secrets ?? [];
  if (!declared.some((secret) => secret.key === key)) {
    throw setSecretRefusals.refuse('EXTENSION_SECRET_NOT_DECLARED');
  }
  return { id, name: record.manifest.name };
}

/** `extensions.set_secret`: save one secret a mini app declares. */
const setSecretCapability = defineCapability({
  id: 'extensions.set_secret',
  title: 'Save a mini app’s secret',
  description:
    'Save the value of one secret the mini app’s manifest declares. It is kept encrypted and ' +
    'never returned. A person’s save waits until they confirm it’s them (`428`); one by an agent ' +
    'DorkOS verified does not.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: pathInput.extend({ value: z.string().min(1).describe('The secret.') }),
  output,
  httpErrors: setSecretRefusals.httpErrors,
  stepUpHold: {
    action: 'extensions.secret',
    readsRequest: true,
    when: async ({ id, key }, deps, { request, identity }) => {
      declaringSecret(await readyExtensionPersonDeps(deps), id, key);
      // Before a verified agent goes on: not from a turn that read outside words, nor an agent
      // DorkOS can't name. A request that says neither is refused.
      const agent = request?.callerFacts?.agentSecretWrite;
      if (agent === 'marked-turn') throw setSecretRefusals.refuse('EXTENSION_SECRET_MARKED_TURN');
      if (agent !== 'allowed') throw setSecretRefusals.refuse('EXTENSION_SECRET_UNKNOWN_AGENT');
      return identity === undefined;
    },
    // The key only: the value never reaches the held input, the sheet or the audit log.
    statement: (_deps, { id, key }) => ({
      target: id,
      input: { key },
      reason: `Save the secret ${key} for the extension ${id}.`,
    }),
  },
  surfaces: {
    http: {
      method: 'put',
      path: '/api/extensions/{id}/secrets/{key}',
      ...OWN_WRITE,
      callerFacts: ['agentSecretWrite'],
      stepUp: { kind: 'setting', subject: 'the secrets extensions hold' },
    },
  },
  invoke: async (deps, { id, key, value }, context) => {
    const ready = await readyExtensionPersonDeps(deps);
    try {
      const extension = declaringSecret(ready, id, key);
      await new ExtensionSecretStore(id, dorkHomeOf(ready)).set(key, value);
      const summary = `Updated secret "${key}" for extension ${extension.name}`;
      await recordChange(ready, context, extension, summary);
      return { ok: true as const };
    } catch (error) {
      if (error instanceof CapabilityToolError) throw error;
      logUnexpectedFailure('extensions.set_secret', error);
      throw setSecretRefusals.refuse('EXTENSION_SECRET_NOT_SAVED');
    }
  },
});

const removeSecretRefusals = ownRefusals({
  ...NOT_INSTALLED,
  EXTENSION_SECRET_NOT_REMOVED: {
    status: 500,
    code: 'internal_error',
    detail: 'Couldn’t delete the secret. Try again.',
    when: 'the secret could not be removed; try again',
  },
});

/** `extensions.remove_secret`: forget one saved secret. */
const removeSecretCapability = defineCapability({
  id: 'extensions.remove_secret',
  title: 'Remove a mini app’s secret',
  description:
    'Forget the saved value of one secret. Removing one that was never saved changes nothing. ' +
    'It never waits for a confirm.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: pathInput,
  output,
  httpErrors: removeSecretRefusals.httpErrors,
  surfaces: {
    http: { method: 'delete', path: '/api/extensions/{id}/secrets/{key}', ...OWN_WRITE },
  },
  invoke: async (deps, { id, key }, context) => {
    const ready = await readyExtensionPersonDeps(deps);
    try {
      const record = ready.manager.get(id);
      if (!record) throw removeSecretRefusals.refuse('EXTENSION_STORE_NOT_FOUND');
      const store = new ExtensionSecretStore(id, dorkHomeOf(ready));
      // Asked before the delete, which never says whether anything was there: the feed reports
      // no removal of a secret that was never set.
      const wasSet = await store.has(key);
      await store.delete(key);
      if (wasSet) {
        const { name } = record.manifest;
        const summary = `Removed secret "${key}" from extension ${name}`;
        await recordChange(ready, context, { id, name }, summary);
      }
      return { ok: true as const };
    } catch (error) {
      if (error instanceof CapabilityToolError) throw error;
      logUnexpectedFailure('extensions.remove_secret', error);
      throw removeSecretRefusals.refuse('EXTENSION_SECRET_NOT_REMOVED');
    }
  },
});

const setSettingRefusals = ownRefusals({
  ...NOT_INSTALLED,
  EXTENSION_SETTING_NOT_DECLARED: {
    status: 400,
    code: 'invalid_request',
    detail: '{id} doesn’t declare a setting named {key}.',
    when: 'the mini app declares no setting by that key',
  },
  EXTENSION_SETTING_NOT_SAVED: {
    status: 500,
    code: 'internal_error',
    detail: 'Couldn’t save the setting. Try again.',
    when: 'the setting could not be saved; try again',
  },
});

/** `extensions.set_setting`: save one setting a mini app declares. */
const setSettingCapability = defineCapability({
  id: 'extensions.set_setting',
  title: 'Save a mini app’s setting',
  description: 'Save the value of one setting the mini app’s manifest declares.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: pathInput.extend({
    value: z.union([z.string(), z.number(), z.boolean()]).describe('The setting’s value.'),
  }),
  output,
  httpErrors: setSettingRefusals.httpErrors,
  surfaces: {
    http: { method: 'put', path: '/api/extensions/{id}/settings/{key}', ...OWN_WRITE },
  },
  invoke: async (deps, { id, key, value }, context) => {
    const ready = await readyExtensionPersonDeps(deps);
    try {
      const record = ready.manager.get(id);
      if (!record) throw setSettingRefusals.refuse('EXTENSION_STORE_NOT_FOUND');
      const declared = record.manifest.serverCapabilities?.settings ?? [];
      if (!declared.some((setting) => setting.key === key)) {
        throw setSettingRefusals.refuse('EXTENSION_SETTING_NOT_DECLARED');
      }
      await new ExtensionSettingsStore(dorkHomeOf(ready), id).set(key, value);
      const { name } = record.manifest;
      const summary = `Updated setting "${key}" for extension ${name}`;
      await recordChange(ready, context, { id, name }, summary);
      return { ok: true as const };
    } catch (error) {
      if (error instanceof CapabilityToolError) throw error;
      logUnexpectedFailure('extensions.set_setting', error);
      throw setSettingRefusals.refuse('EXTENSION_SETTING_NOT_SAVED');
    }
  },
});

const resetSettingRefusals = ownRefusals({
  ...NOT_INSTALLED,
  EXTENSION_SETTING_NOT_RESET: {
    status: 500,
    code: 'internal_error',
    detail: 'Couldn’t delete the setting. Try again.',
    when: 'the setting could not be reset; try again',
  },
});

/** `extensions.reset_setting`: put one setting back to its default. */
const resetSettingCapability = defineCapability({
  id: 'extensions.reset_setting',
  title: 'Reset a mini app’s setting to its default',
  description:
    'Forget the saved value of one setting, so it reads as the manifest’s default again. ' +
    'Resetting one already at its default changes nothing.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: pathInput,
  output,
  httpErrors: resetSettingRefusals.httpErrors,
  surfaces: {
    http: { method: 'delete', path: '/api/extensions/{id}/settings/{key}', ...OWN_WRITE },
  },
  invoke: async (deps, { id, key }, context) => {
    const ready = await readyExtensionPersonDeps(deps);
    try {
      const record = ready.manager.get(id);
      if (!record) throw resetSettingRefusals.refuse('EXTENSION_STORE_NOT_FOUND');
      const store = new ExtensionSettingsStore(dorkHomeOf(ready), id);
      // Read first: resetting a setting already at its default changed nothing to report.
      const hadStoredValue = (await store.get(key)) !== null;
      await store.delete(key);
      if (hadStoredValue) {
        const { name } = record.manifest;
        const summary = `Reset setting "${key}" to its default for extension ${name}`;
        await recordChange(ready, context, { id, name }, summary);
      }
      return { ok: true as const };
    } catch (error) {
      if (error instanceof CapabilityToolError) throw error;
      logUnexpectedFailure('extensions.reset_setting', error);
      throw resetSettingRefusals.refuse('EXTENSION_SETTING_NOT_RESET');
    }
  },
});

/** One mini app's secret and setting writes, served on `/api/extensions` by the mount. */
export const extensionStoreWriteCapabilities = [
  setSecretCapability,
  removeSecretCapability,
  setSettingCapability,
  resetSettingCapability,
] as const;

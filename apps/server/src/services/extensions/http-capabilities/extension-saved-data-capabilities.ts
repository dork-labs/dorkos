/**
 * Reading what one mini app saved, served by the capability mount on `/api/extensions`
 * (DOR-4978, once hand routes):
 *
 * | Capability             | Path                              | File                          |
 * | ---------------------- | --------------------------------- | ----------------------------- |
 * | `extensions.get_data`  | `GET /api/extensions/{id}/data`   | `data.json`, its server half's |
 * | `extensions.get_prefs` | `GET /api/extensions/{id}/prefs`  | `prefs.json`, its screens'     |
 *
 * Neither hand route asked who was calling beyond the session gate, so neither does: the app, a
 * mini app's own page and an agent read as before. A program that reaches only its own chats is
 * refused both, by path and by id (`lib/program-reach/chat-doors.ts`). A mini app that has saved
 * nothing answers `204` on the path; by id, where a success is always `200`, it answers `null`.
 *
 * The writes beside them stay hand routes: each is bound to the mini app that makes it
 * (`routes/extension-write-binding.ts`), a bar the mount does not have.
 *
 * @module services/extensions/http-capabilities/extension-saved-data-capabilities
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { HttpInputRefusal } from '@dorkos/shared/capabilities';

import {
  CapabilityToolError,
  defineCapability,
  ownRefusals,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import { logUnexpectedFailure, UNEXPECTED_FAILURE } from '../../../lib/http/unexpected-failure.js';
import { logger } from '../../../lib/logger.js';
import {
  PREFS_FILENAME,
  resolveBlobPath,
  resolveExtensionDataDir,
} from '../extension-data-paths.js';
import { SAFE_EXT_ID } from './extension-door-words.js';
import {
  readyExtensionPersonDeps,
  type ExtensionPersonDeps,
} from './extension-person-capabilities.js';

/** Why these need no permission area. */
const AREA_NOTE = 'one mini app’s own saved data, as its hand routes served it';

/** What a bad id answers, as the hand routes said it. */
const BAD_ID: HttpInputRefusal = {
  detail: 'Use an extension id in lowercase, like my-extension.',
};

/** The extension a path names. */
const input = z.object({ id: z.string().regex(SAFE_EXT_ID).describe('The extension’s id.') });

/** Whatever JSON the mini app saved. */
const output = z.unknown().describe('The saved JSON, as written.');

/** Where a mini app's data lives, from the server's own deps; a fault when it handed none over. */
function placesOf(deps: ExtensionPersonDeps) {
  if (!deps.dorkHome) throw new Error('The extension stores are unavailable.');
  return { manager: deps.manager, dorkHome: deps.dorkHome, getCwd: deps.getCwd ?? (() => null) };
}

/** The file's JSON, or nothing saved: a missing file and one that is not JSON answer the same. */
async function savedJson(file: string, context: CapabilityHandlerContext): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf-8')) as unknown;
  } catch {
    context.httpAnswer?.status(204);
    return null;
  }
}

const dataRefusals = ownRefusals({
  EXTENSION_DATA_NOT_FOUND: {
    status: 404,
    code: 'not_found',
    detail: 'No extension named {id} is installed.',
    when: 'no extension by that id is installed',
  },
  EXTENSION_DATA_FAILED: {
    status: 500,
    code: 'internal_error',
    detail: 'Couldn’t read the extension’s data. Try again.',
    when: 'the data could not be read; try again',
  },
});

/** `extensions.get_data`: what a mini app's server half saved. */
const getDataCapability = defineCapability({
  id: 'extensions.get_data',
  title: 'Read the data a mini app’s server half keeps',
  description:
    'The JSON its server half saved (`ctx.storage`), as written. `204` when it has saved nothing.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input,
  output,
  httpErrors: dataRefusals.httpErrors,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/extensions/{id}/data',
      successes: [204],
      inputRefusal: BAD_ID,
    },
  },
  invoke: async (deps, { id }, context) => {
    const ready = await readyExtensionPersonDeps(deps);
    try {
      const { manager, dorkHome, getCwd } = placesOf(ready);
      const file = resolveBlobPath(id, manager, dorkHome, getCwd);
      if (!file) throw dataRefusals.refuse('EXTENSION_DATA_NOT_FOUND');
      return await savedJson(file, context);
    } catch (error) {
      if (error instanceof CapabilityToolError) throw error;
      logger.error(`[Extensions] Failed to read data for ${id}`, error);
      throw dataRefusals.refuse('EXTENSION_DATA_FAILED');
    }
  },
});

const prefsRefusals = ownRefusals({
  ...UNEXPECTED_FAILURE,
  EXTENSION_PREFS_NOT_FOUND: {
    status: 404,
    code: 'not_found',
    detail: 'No app named {id} is installed.',
    when: 'no mini app by that id is installed',
  },
});

/** `extensions.get_prefs`: what a mini app's screens saved. */
const getPrefsCapability = defineCapability({
  id: 'extensions.get_prefs',
  title: 'Read the data a mini app’s screens keep',
  description:
    'What `api.loadData()` reads inside the mini app’s frame: its own file, kept apart from the ' +
    'data its server half keeps. `204` when it has saved nothing.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input,
  output,
  httpErrors: prefsRefusals.httpErrors,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/extensions/{id}/prefs',
      successes: [204],
      inputRefusal: BAD_ID,
    },
  },
  invoke: async (deps, { id }, context) => {
    const ready = await readyExtensionPersonDeps(deps);
    try {
      const { manager, dorkHome, getCwd } = placesOf(ready);
      const dir = resolveExtensionDataDir(id, manager, dorkHome, getCwd);
      if (!dir) throw prefsRefusals.refuse('EXTENSION_PREFS_NOT_FOUND');
      return await savedJson(path.join(dir, PREFS_FILENAME), context);
    } catch (error) {
      if (error instanceof CapabilityToolError) throw error;
      logUnexpectedFailure('extensions.get_prefs', error);
      throw prefsRefusals.refuse('UNEXPECTED_FAILURE');
    }
  },
});

/** What one mini app saved, served on `/api/extensions` by the mount. */
export const extensionSavedDataCapabilities = [getDataCapability, getPrefsCapability] as const;

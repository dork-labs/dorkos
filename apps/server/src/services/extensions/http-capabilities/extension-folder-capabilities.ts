/**
 * The two mini app rescans the capability mount serves on `/api/extensions`
 * (DOR-4978): look again at every folder, and load the mini apps of the folder
 * the app now works in.
 *
 * | Capability               | Path                                 |
 * | ------------------------ | ------------------------------------ |
 * | `extensions.rescan`      | `POST /api/extensions/rescans`       |
 * | `extensions.follow_folder` | `POST /api/extensions/cwd-changed` |
 *
 * ## Who may: the hand routes' callers
 *
 * Neither hand route asked who was calling, so neither is person-only: an agent
 * reaches them as it could before, now through `dorkos call`, and gets no MCP
 * tool for them. Neither approves, turns on or runs anything a person has not
 * allowed: a rescan finds what is on disk, and the extension manager's own
 * approval rules decide what runs. No permission area.
 *
 * A network sign-in is refused a rescan before the mount, by the network level's
 * refused-route list, as on the hand route. Following a folder answered the network
 * on purpose, so it declares `handler-rules` and keeps no rule of its own
 * (`http/hand-routes/network-reach.baseline.json`). Every refusal is the hand
 * route's sentence (`extension-door-words.ts`).
 *
 * @module services/extensions/http-capabilities/extension-folder-capabilities
 */
import { z } from 'zod';
import { ExtensionListItemSchema } from '@dorkos/shared/extension-list-schemas';

import {
  CapabilityToolError,
  defineCapability,
} from '../../core/capabilities/capability-definition.js';
import { logger } from '../../../lib/logger.js';
import { readyExtensionPersonDeps } from './extension-person-capabilities.js';

/** Why these need no permission area. */
const AREA_NOTE = 'looking again for mini apps on disk; what runs still needs a person’s yes';

/** `extensions.rescan`: look again at every folder and rebuild what changed. */
export const rescanExtensionsCapability = defineCapability({
  id: 'extensions.rescan',
  title: 'Look again for mini apps',
  description:
    'Ask DorkOS to look again at every folder mini apps live in and rebuild what changed. ' +
    'Answers the list as it stands now; the scan runs after, and every open window hears ' +
    'what it changed. Runs nothing a person has not allowed.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({}),
  output: z.array(ExtensionListItemSchema),
  surfaces: { http: { method: 'post', path: '/api/extensions/rescans' } },
  invoke: async (deps) => {
    const { manager } = await readyExtensionPersonDeps(deps);
    try {
      manager.requestRefresh();
      // A plain copy of each record, so it fits the list item's open shape.
      return manager.listPublic().map((record) => ({ ...record }));
    } catch (error) {
      logger.error('[Extensions] Failed to reload extensions', error);
      throw new CapabilityToolError({
        code: 'EXTENSION_RESCAN_FAILED',
        error: 'EXTENSION_RESCAN_FAILED',
      });
    }
  },
});

/** `extensions.follow_folder`: load the mini apps of the folder the app works in now. */
export const followFolderCapability = defineCapability({
  id: 'extensions.follow_folder',
  title: 'Load a folder’s mini apps',
  description:
    'Tell DorkOS which folder the app works in now (`cwd`, or `null` for none), so it loads ' +
    'that project’s mini apps and puts away the last one’s. Answers which ids were added and ' +
    'removed, and whether anything changed.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({
    cwd: z.string().nullable().describe('The folder the app works in now, or `null` for none.'),
  }),
  output: z.object({
    changed: z.boolean().describe('Whether any mini app was added or removed.'),
    added: z.array(z.string()).describe('The ids loaded for this folder.'),
    removed: z.array(z.string()).describe('The ids put away with the last folder.'),
  }),
  surfaces: { http: { method: 'post', path: '/api/extensions/cwd-changed' } },
  network: 'handler-rules',
  invoke: async (deps, { cwd }) => {
    const { manager } = await readyExtensionPersonDeps(deps);
    try {
      const diff = await manager.updateCwd(cwd);
      const changed = diff.added.length > 0 || diff.removed.length > 0;
      if (changed) {
        logger.info(
          `[Extensions] CWD changed: +${diff.added.length} -${diff.removed.length} extensions`
        );
      }
      return { changed, added: diff.added, removed: diff.removed };
    } catch (error) {
      logger.error('[Extensions] Failed to handle CWD change', error);
      throw new CapabilityToolError({
        code: 'EXTENSION_FOLDER_FAILED',
        error: 'EXTENSION_FOLDER_FAILED',
      });
    }
  },
});

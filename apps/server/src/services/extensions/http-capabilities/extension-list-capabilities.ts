/**
 * The two mini app lists the capability mount serves on `/api/extensions`
 * (DOR-4978), each a page at a time (DOR-4982):
 *
 * | Capability                    | Path                                |
 * | ----------------------------- | ----------------------------------- |
 * | `extensions.list`             | `GET /api/extensions`               |
 * | `extensions.list_approval_sets` | `GET /api/extensions/approval-sets` |
 *
 * ## Who may read them: the hand routes' readers
 *
 * Neither hand route asked who was calling, so neither is person-only: an
 * agent reads them as it could before, now also through `dorkos call`, and
 * gets no MCP tool for them (its own tool is `list_extensions`). Each names
 * what the team installed: ids, versions, statuses and display text the
 * Settings page already shows. The order is the hand routes' own
 * (`listing/extension-list-pages.ts`), and a failure answers their sentence.
 *
 * @module services/extensions/http-capabilities/extension-list-capabilities
 */
import { PageQuerySchema } from '@dorkos/shared/paging';
import {
  ExtensionApprovalSetsPageSchema,
  ExtensionListPageSchema,
} from '@dorkos/shared/extension-list-schemas';

import {
  CapabilityToolError,
  defineCapability,
  invalidCursor,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import { assertPageCursor, keysetPage } from '../../../lib/paging/keyset-page.js';
import { logger } from '../../../lib/logger.js';
import { listApprovalSets } from '../groups/extension-approval-set.js';
import {
  approvalSetKey,
  installedExtensionKey,
  installedExtensionRows,
} from '../listing/extension-list-pages.js';
import { extensionPersonDepsOf } from './extension-person-capabilities.js';

/** Why these reads need no permission area. */
const AREA_NOTE = 'reading which mini apps the team installed';

/** How every page reads, said in each description. */
const PAGES =
  ' A page at a time: pass `nextCursor` back as `cursor` for the next; a cursor this list did ' +
  'not give is refused with `400 invalid_request`.';

/**
 * Read a list, or refuse with its hand route's failure sentence.
 *
 * @param code - The tool code the failure answers with.
 * @param what - What was being read, for the log.
 * @param read - Reads every row.
 */
async function readOrRefuse<T>(code: string, what: string, read: () => T | Promise<T>) {
  try {
    return await read();
  } catch (error) {
    logger.error(`[Extensions] Failed to list ${what}`, error);
    throw new CapabilityToolError({ code, error: code });
  }
}

/** `extensions.list`: every mini app this computer found. */
export const listExtensionsCapability = defineCapability({
  id: 'extensions.list',
  title: 'List the installed mini apps',
  description:
    'Every mini app DorkOS found, with where it stands, in the order DorkOS found them: each ' +
    'copy that runs, then each older copy a newer one from the same trusted source shadows, ' +
    'with `shadowedBy` set. Every page in turn is the whole list in that order. A mini app ' +
    `installed, removed or rescanned while paging can repeat or be missed.${PAGES}`,
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: PageQuerySchema.strict(),
  output: ExtensionListPageSchema,
  surfaces: { http: { method: 'get', path: '/api/extensions' } },
  invoke: async (deps, query) => {
    const { manager } = extensionPersonDepsOf(deps);
    // A cursor this list did not give is refused before the list is read.
    assertPageCursor('extensions', query.cursor, invalidCursor);
    // Found order, which is the order the Settings page always showed.
    const rows = await readOrRefuse('EXTENSION_LIST_FAILED', 'extensions', () =>
      installedExtensionRows(manager)
    );
    const page = keysetPage('extensions', rows, installedExtensionKey, query, invalidCursor);
    // A plain copy of each record, so it fits the list item's open shape.
    return {
      extensions: page.items.map(({ record }) => ({ ...record })),
      nextCursor: page.nextCursor,
    };
  },
});

/** `extensions.list_approval_sets`: the plugins whose mini apps wait together. */
export const listApprovalSetsCapability = defineCapability({
  id: 'extensions.list_approval_sets',
  title: 'List the mini apps waiting together',
  description:
    'One entry per plugin with two or more mini apps waiting for a first OK. A member joins ' +
    'only when the plugin’s installed-files record lists its manifest with matching bytes: one ' +
    'an agent made, a dev link, or a folder added to the plugin later never joins. A member ' +
    'allowed before keeps its own card. `grant` is the waiting members’ combined grant, from ' +
    'the same members `setHash` binds. By plugin, Z to A; a set allowed or changed while ' +
    `paging can repeat or be missed.${PAGES}`,
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: PageQuerySchema.strict(),
  output: ExtensionApprovalSetsPageSchema,
  surfaces: { http: { method: 'get', path: '/api/extensions/approval-sets' } },
  invoke: async (deps, query) => {
    const { manager } = extensionPersonDepsOf(deps);
    assertPageCursor('approval-sets', query.cursor, invalidCursor);
    const sets = await readOrRefuse(
      'EXTENSION_SETS_FAILED',
      'extension sets waiting for approval',
      () => listApprovalSets(manager)
    );
    const page = keysetPage('approval-sets', sets, approvalSetKey, query, invalidCursor);
    return { sets: page.items, nextCursor: page.nextCursor };
  },
});

/** The mini app lists, served on `/api/extensions` by the mount. */
export const extensionListDomain: CapabilityDomain = {
  name: 'extensions',
  assertDeps: extensionPersonDepsOf,
  capabilities: [listExtensionsCapability, listApprovalSetsCapability],
};

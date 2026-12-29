/**
 * The two mini app lists the capability mount serves on `/api/extensions`
 * (DOR-4978), each a page at a time (DOR-4982):
 *
 * | Capability                    | Path                                |
 * | ----------------------------- | ----------------------------------- |
 * | `extensions.list`             | `GET /api/extensions`               |
 * | `extensions.list_approval_sets` | `GET /api/extensions/approval-sets` |
 * | `extensions.list_trusted_sources` | `GET /api/extensions/trusted-sources` |
 *
 * Its domain also carries the two rescans (`extension-folder-capabilities.ts`), the
 * approval and step-up lists (`extension-approval-list-capabilities.ts`), one mini
 * app's own reads and server start (`extension-store-capabilities.ts`), its secrets and
 * settings (`extension-store-write-capabilities.ts`), its video links
 * (`extension-media-ticket-capability.ts`), its own page's answers
 * (`extension-decision-answer-capabilities.ts`), what it saved
 * (`extension-saved-data-capabilities.ts`), a person's yes to its code
 * (`extension-approve-capabilities.ts`), its settings for one project
 * (`extension-project-settings-capability.ts`), a person's switches for one
 * (`extension-switch-capabilities.ts`) and the writes to the trusted sources
 * (`extension-trust-capabilities.ts`).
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
import { z } from 'zod';
import { PageQuerySchema, nextCursorOutput } from '@dorkos/shared/paging';
import { TrustedSourceSchema } from '@dorkos/shared/extension-approval-schemas';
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
import { assertPageCursor, keysetPage, listPosition } from '../../../lib/paging/keyset-page.js';
import { logger } from '../../../lib/logger.js';
import { listApprovalSets } from '../groups/extension-approval-set.js';
import {
  approvalSetKey,
  installedExtensionKey,
  installedExtensionRows,
} from '../listing/extension-list-pages.js';
import {
  extensionPersonDepsOf,
  readyExtensionPersonDeps,
} from './extension-person-capabilities.js';
import {
  followFolderCapability,
  rescanExtensionsCapability,
} from './extension-folder-capabilities.js';
import { extensionApprovalListCapabilities } from './extension-approval-list-capabilities.js';
import { extensionStoreCapabilities } from './extension-store-capabilities.js';
import { extensionStoreWriteCapabilities } from './extension-store-write-capabilities.js';
import { createMediaTicketCapability } from './extension-media-ticket-capability.js';
import { answerOwnDecisionCapability } from './extension-decision-answer-capabilities.js';
import { extensionApproveCapabilities } from './extension-approve-capabilities.js';
import { setProjectSettingsCapability } from './extension-project-settings-capability.js';
import { extensionSavedDataCapabilities } from './extension-saved-data-capabilities.js';
import { extensionSwitchCapabilities } from './extension-switch-capabilities.js';
import { extensionForwardCapabilities } from './extension-forward-capabilities.js';
import { extensionRoomCapabilities } from './extension-room-capabilities.js';
import { extensionStartWorkCapabilities } from './extension-start-work-capability.js';
import { extensionTrustCapabilities } from './extension-trust-capabilities.js';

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
const listExtensionsCapability = defineCapability({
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
    const { manager } = await readyExtensionPersonDeps(deps);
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
const listApprovalSetsCapability = defineCapability({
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
    const { manager } = await readyExtensionPersonDeps(deps);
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

/**
 * `extensions.list_trusted_sources`: the code sources a person trusts outright.
 * The hand route asked nobody who was calling, and the list names `owner/repo`
 * only, so any caller reads it. Trusting and stopping are the owner's alone
 * (`extension-trust-capabilities.ts`).
 */
const listTrustedSourcesCapability = defineCapability({
  id: 'extensions.list_trusted_sources',
  title: 'List the code sources a person trusts',
  description:
    'Every source a person chose to trust outright, in the order they trusted it. An extension ' +
    'whose copy provably came from one of these (DorkOS’s own installer recorded fetching it ' +
    'from there) runs without asking first. A copy that only claims a source never counts. A ' +
    `source trusted or dropped while paging can repeat or be missed.${PAGES}`,
  tier: 'observe',
  area: null,
  areaNote: 'reading which code sources a person trusts, by `owner/repo` only',
  input: PageQuerySchema.strict(),
  output: z.object({ sources: z.array(TrustedSourceSchema), nextCursor: nextCursorOutput }),
  surfaces: { http: { method: 'get', path: '/api/extensions/trusted-sources' } },
  invoke: async (deps, query) => {
    const { trustedSources } = extensionPersonDepsOf(deps);
    assertPageCursor('trusted-sources', query.cursor, invalidCursor);
    // The settings file's order, kept by each row's place in it.
    const rows = (trustedSources?.() ?? []).map((row, index) => ({
      row,
      index,
    }));
    const page = keysetPage(
      'trusted-sources',
      rows,
      ({ row, index }) => [listPosition(index), row.source],
      query,
      invalidCursor
    );
    return { sources: page.items.map(({ row }) => row), nextCursor: page.nextCursor };
  },
});

/**
 * The mini app lists, the trusted sources, the two rescans, the approval and step-up
 * lists, one mini app's own reads and a person's switches for one, served on
 * `/api/extensions` by the mount.
 */
export const extensionListDomain: CapabilityDomain = {
  name: 'extensions',
  assertDeps: extensionPersonDepsOf,
  capabilities: [
    listExtensionsCapability,
    listApprovalSetsCapability,
    listTrustedSourcesCapability,
    rescanExtensionsCapability,
    followFolderCapability,
    ...extensionApprovalListCapabilities,
    ...extensionStoreCapabilities,
    ...extensionStoreWriteCapabilities,
    createMediaTicketCapability,
    answerOwnDecisionCapability,
    ...extensionSavedDataCapabilities,
    ...extensionApproveCapabilities,
    setProjectSettingsCapability,
    ...extensionSwitchCapabilities,
    ...extensionTrustCapabilities,
    ...extensionForwardCapabilities,
    ...extensionRoomCapabilities,
    ...extensionStartWorkCapabilities,
  ],
};

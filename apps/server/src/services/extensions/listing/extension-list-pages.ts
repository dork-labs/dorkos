/**
 * The mini app lists a page at a time (DOR-4982): the installed mini apps,
 * those waiting for a first yes, the approvals left behind, and the plugins
 * whose mini apps wait together. Each pages newest first on its key, the id
 * breaking a tie: the first two on the capability mount
 * (`http-capabilities/extension-list-capabilities.ts`), the rest through
 * `answerPage` (`lib/paging/hand-route-page.ts`).
 *
 * None of these rows carries a time that never changes, so each key says what
 * it is: the installed list keeps its own order, the others go by id or plugin. Mini apps and approvals come and go with a rescan or an answer, so
 * one can repeat or be missed across pages; the OpenAPI descriptions say so.
 *
 * Two lists show a reader that is not the person (an agent) the same rows
 * with no folder paths. Their cursor names the reader's kind, so a cursor the
 * person was given is refused to an agent and the other way round.
 *
 * @module services/extensions/listing/extension-list-pages
 */
import type { ExtensionRecordPublic } from '@dorkos/extension-api';
import type { ExtensionApprovalSet } from '@dorkos/shared/extension-approval-schemas';
import type { StaleExtensionApproval } from '@dorkos/shared/extension-list-schemas';
import { listPosition, type PageKey } from '../../../lib/paging/keyset-page.js';
import type { ExtensionManager } from '../extension-manager.js';

/** The empty first part of a key, for a list whose rows have no time: the order is by id alone. */
const NO_TIME = '';

/** One installed mini app, at its place in the installed list's order. */
export interface InstalledExtensionRow {
  /** The mini app, as every caller reads it. */
  readonly record: ExtensionRecordPublic;
  /** Its place in the order. */
  readonly index: number;
}

/**
 * Every row of `GET /api/extensions`, in the order the whole list has always
 * come in: every copy that runs, in discovery order, then each older copy a
 * newer one of the same trusted source shadows. Paged on
 * {@link installedExtensionKey}, each row's place in that order, so a reader
 * of every page gets the same array the list answered before it paged. A
 * rescan between pages can repeat or miss a row.
 *
 * @param manager - The extension manager.
 */
export function installedExtensionRows(
  manager: Pick<ExtensionManager, 'listPublic' | 'listShadowedPublic'>
): InstalledExtensionRow[] {
  return [...manager.listPublic(), ...manager.listShadowedPublic()].map((record, index) => ({
    record,
    index,
  }));
}

/** An installed mini app's key: its place in the order, then its id. */
export const installedExtensionKey = ({ record, index }: InstalledExtensionRow): PageKey => [
  listPosition(index),
  record.id,
];

/**
 * The list name a reader-shaped list binds into its cursor.
 *
 * @param list - The list.
 * @param forPerson - Whether the reader is the person (paths shown) or not.
 */
export function readerList(list: string, forPerson: boolean): string {
  return `${list}:${forPerson ? 'person' : 'agent'}`;
}

/** A waiting copy's key: when it was first seen waiting, then its id. */
export const pendingApprovalKey = (row: { since: string; id: string }): PageKey => [
  row.since,
  row.id,
];

/** An approval left behind has no time: by id, Z to A. */
export const staleApprovalKey = (row: StaleExtensionApproval): PageKey => [NO_TIME, row.id];

/** A plugin's waiting set has no time: by plugin, Z to A. */
export const approvalSetKey = (row: ExtensionApprovalSet): PageKey => [NO_TIME, row.plugin];

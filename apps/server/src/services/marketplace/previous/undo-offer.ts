/**
 * What the installed list says about undo (DOR-4852): the earlier version a
 * person approved, when DorkOS kept it, so the app can offer "Undo update".
 *
 * It reads only each kept version's facts, never its files: whether the files
 * still hash to them is checked when the undo runs, under the install lock.
 *
 * @module services/marketplace/previous/undo-offer
 */
import { readKeptVersion } from './kept-version.js';

/** The earlier version an undo would put back. */
export interface UndoOffer {
  /** Its version. */
  version: string;
  /** The content hash a person approved it at; the undo is held to it. */
  contentHash: string;
}

/** The parts of an installed row this reads. */
interface UndoableRow {
  name: string;
  installPath: string;
  linked?: true;
  devLink?: unknown;
}

/**
 * Each row with `undo` set when an earlier approved version is kept for it.
 * A linked or dev-linked install is never offered: undo refuses those.
 *
 * @param dorkHome - The data directory.
 * @param rows - The installed rows.
 */
export async function withUndoOffers<Row extends UndoableRow>(
  dorkHome: string,
  rows: readonly Row[]
): Promise<Array<Row & { undo?: UndoOffer }>> {
  return Promise.all(
    rows.map(async (row) => {
      if (row.linked || row.devLink) return row;
      const kept = await readKeptVersion(dorkHome, row.installPath, 'previous');
      // A kept version of another package is never offered for this one.
      if (!kept || kept.facts.name !== row.name) return row;
      const { version, contentHash } = kept.facts;
      return { ...row, undo: { version, contentHash } };
    })
  );
}

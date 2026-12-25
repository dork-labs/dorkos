/**
 * The clone gate's port to the space's tree reader (step C23b).
 *
 * What a cloned tree brings into a folder sessions run in is read by the
 * marketplace's own rules, which are the space's, so each boot fills this slot
 * (`startup/compose/space.ts`). Unfilled, a clone is refused, never let
 * through unread.
 *
 * @module server/services/workspace/tree-reader
 */
import type { TreeDisclosures } from '@dorkos/shared/tree-disclosures';

/** Reads what a staged tree brings into a folder sessions run in. */
type TreeReader = (dir: string) => Promise<TreeDisclosures>;

let reader: TreeReader | undefined;

/**
 * Hand the clone gate the space's tree reader, or take it back.
 *
 * @param next - The reader (`core/agent-templates/tree-disclosures.ts`).
 */
export function setTreeReader(next: TreeReader | undefined): void {
  reader = next;
}

/**
 * Read what a staged clone brings.
 *
 * @param dir - The staged clone.
 * @throws When no boot has handed the reader in.
 */
export async function readTree(dir: string): ReturnType<TreeReader> {
  if (!reader) throw new Error('No tree reader is wired, so a clone cannot be checked.');
  return reader(dir);
}

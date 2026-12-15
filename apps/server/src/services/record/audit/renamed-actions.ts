/**
 * Audit action families an earlier release wrote under another name.
 *
 * Audit rows are append-only and hash-chained, so a stored row keeps the name
 * it was written with forever. Readers match on meaning instead: a query for
 * the current name finds the old rows, and a query for the old name finds the
 * new ones. `commitment.*` became `todo.*` (DOR-5699; the word left the UI in
 * DOR-3933).
 *
 * @module services/record/audit/renamed-actions
 */
import { auditEvents, or, sql, type SQL } from '@dorkos/db';
import { escapeLike } from './visibility.js';

/** Current family prefix → the prefix stored rows from before the rename carry. */
const RENAMED_ACTION_FAMILIES: Readonly<Record<string, string>> = {
  'todo.': 'commitment.',
};

/**
 * Every stored prefix one action prefix stands for.
 *
 * The prefix always matches as written, so `c` still finds old `commitment.*`
 * rows. On top of that, an old row also matches when its action under the
 * current name starts with the prefix (`t`, `todo`, `todo.kept`), and a new row
 * matches when the prefix is the old family's word or reaches into it
 * (`commitment`, `commitment.kept`), never a longer word like `commitments`.
 *
 * @param prefix - The action prefix a reader asked for.
 * @returns The prefix itself, then any stored spellings of it.
 */
export function storedActionPrefixes(prefix: string): string[] {
  const prefixes = new Set([prefix]);
  for (const [current, old] of Object.entries(RENAMED_ACTION_FAMILIES)) {
    if (current.startsWith(prefix)) prefixes.add(old);
    else if (prefix.startsWith(current)) prefixes.add(old + prefix.slice(current.length));
    if (`${prefix}.` === old) prefixes.add(current);
    else if (prefix.startsWith(old)) prefixes.add(current + prefix.slice(old.length));
  }
  return [...prefixes];
}

/**
 * The SQL condition for an action prefix, old names included.
 *
 * @param prefix - The action prefix a reader asked for.
 */
export function actionPrefixCondition(prefix: string): SQL {
  const likes = storedActionPrefixes(prefix).map(
    (each) => sql`${auditEvents.action} LIKE ${`${escapeLike(each)}%`} ESCAPE '\\'`
  );
  return or(...likes)!;
}

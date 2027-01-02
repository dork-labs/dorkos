/**
 * Actions DorkOS never runs because the service's own version is broken (DOR-5833).
 *
 * Google Docs' "insert text in table cell" works out the cell's place as if every cell were empty,
 * so once the table has text it writes somewhere else and still reports success. Composio's own
 * description says so. It is checked when a list is read and again when an action runs, so an
 * agent that was given the action before loses it too, and its stored access stays as it was.
 *
 * Add an action only with proof that it does the wrong thing, and remove it once the service
 * fixes it.
 *
 * @module services/connectors/execution/withheld-actions
 */

/** The action that does the same work safely, by app. Google Super carries Docs' actions too. */
const SAFE_TEXT_ACTION_BY_WITHHELD: ReadonlyMap<string, string> = new Map([
  ['GOOGLEDOCS_INSERT_TEXT_IN_TABLE_CELL', 'GOOGLEDOCS_INSERT_TEXT_ACTION'],
  ['GOOGLESUPER_INSERT_TEXT_IN_TABLE_CELL', 'GOOGLESUPER_INSERT_TEXT_ACTION'],
]);

/** How to write in a table cell with the app's plain insert action. */
function tableCellSteps(safeAction: string): string {
  return (
    "To write in a table cell, read the document and find that cell's startIndex, then use " +
    `${safeAction} with insertion_index set to startIndex + 1. Read the document again before ` +
    'the next cell, because new text moves everything after it.'
  );
}

/**
 * Why an action is never run and what to use instead, or `null` for every other action.
 *
 * @param operationSlug - The action's id, as the service names it.
 */
export function withheldActionRefusal(operationSlug: string): string | null {
  const safeAction = SAFE_TEXT_ACTION_BY_WITHHELD.get(operationSlug.toUpperCase());
  if (!safeAction) return null;
  return (
    'DorkOS turned this action off: it can put text in the wrong place when the table already ' +
    `has text. ${tableCellSteps(safeAction)}`
  );
}

/**
 * Drop the actions DorkOS never runs from a list an agent reads.
 *
 * @param actions - The actions granted to the agent.
 */
export function withoutWithheldActions<T extends { operationSlug: string }>(
  actions: readonly T[]
): T[] {
  return actions.filter((action) => withheldActionRefusal(action.operationSlug) === null);
}

/**
 * The safe steps for a list that holds the plain insert action, or `null` when it holds none.
 *
 * @param actions - The actions the agent is shown.
 */
export function withheldActionsNote(
  actions: readonly { readonly operationSlug: string }[]
): string | null {
  const slugs = new Set(actions.map((action) => action.operationSlug.toUpperCase()));
  const safeAction = [...SAFE_TEXT_ACTION_BY_WITHHELD.values()].find((slug) => slugs.has(slug));
  return safeAction ? tableCellSteps(safeAction) : null;
}

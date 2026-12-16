/**
 * How a marketplace's security-fix summary reads in the app (DOR-3069,
 * designer spec §1 and §5): quoted and named as the marketplace's words, on
 * one line, cut on a word at 200 characters. Plain text: whoever draws it
 * never renders it as markdown or links.
 *
 * @module features/marketplace/lib/security-fix-copy
 */

/** The longest summary shown before it is cut on a word. */
const SECURITY_SUMMARY_SHOWN_MAX = 200;

/**
 * `text` whole when it fits under `max`, else cut at its last space before it, with "…".
 *
 * @internal Exported for testing.
 */
export function cutOnWord(text: string, max: number): string {
  const chars = [...text];
  // The schema caps a summary at the same length, so one that fits is whole.
  if (chars.length <= max) return text;
  const head = chars.slice(0, max - 1).join('');
  const space = head.lastIndexOf(' ');
  return `${(space > max / 2 ? head.slice(0, space) : head).trimEnd()}…`;
}

/**
 * `garden-market says: "…"`: the newest fix's summary with one, labelled as
 * the marketplace's. `undefined` when no fix carries one.
 *
 * @param marketplace - The marketplace the update comes from.
 * @param fixes - The marked releases the update reaches, oldest first.
 */
export function securityFixSummary(
  marketplace: string,
  fixes: readonly { version: string; summary?: string }[] | undefined
): string | undefined {
  const summary = [...(fixes ?? [])].reverse().find((fix) => fix.summary)?.summary;
  if (!summary) return undefined;
  const line = summary.replace(/\s+/g, ' ').trim();
  return `${marketplace} says: “${cutOnWord(line, SECURITY_SUMMARY_SHOWN_MAX)}”`;
}

/**
 * A stored activity summary as a row draws it.
 *
 * @module entities/activity/lib/activity-summary
 */
import type { ActivityRowItem } from '../model/activity-types';

/** An ISO 8601 date and time with its zone, as the server writes one into a sentence. */
const ISO_TIME = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})\b/g;

/** Words that need the name before them to make sense: "Ada and Forge…", "Ada is…". */
const NEEDS_SUBJECT = /^(?:and|or|is|was|has|had|can|will)\b/;

/**
 * The summary for a row that already names its actor: times read in the
 * viewer's own clock, and a leading actor name dropped so it isn't said twice.
 *
 * Done when drawn, not when written: the server can't know the viewer's time
 * zone, and rows already stored read right too.
 *
 * @param item - The row.
 */
export function readableSummary(
  item: Pick<ActivityRowItem, 'summary' | 'actorLabel' | 'occurredAt'>
): string {
  const occurred = new Date(item.occurredAt);
  const text = item.summary.replace(ISO_TIME, (iso) => localTime(iso, occurred));

  const name = `${item.actorLabel} `;
  if (!item.actorLabel || !text.startsWith(name)) return text;
  const rest = text.slice(name.length);
  // Only a verb follows: "Claude Code connected" by "Claude" keeps its name.
  if (!/^[a-z]/.test(rest) || NEEDS_SUBJECT.test(rest)) return text;
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

/** One time in the viewer's clock: the day, and the year, only when they aren't the row's own. */
function localTime(iso: string, occurred: Date): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const time = date.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
  if (date.toDateString() === occurred.toDateString()) return time;
  const day = date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() !== occurred.getFullYear() && { year: 'numeric' }),
  });
  return `${day}, ${time}`;
}

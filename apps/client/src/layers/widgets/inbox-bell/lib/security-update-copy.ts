/**
 * The words of the Inbox's security-fix card (DOR-3069, designer spec §1).
 * The summary is the marketplace's own text, so it is always quoted and
 * named as theirs, and drawn as plain text.
 *
 * @module widgets/inbox-bell/lib/security-update-copy
 */
import type { SecurityUpdateNotice } from '@dorkos/shared/marketplace-schemas';

/** The longest summary the card shows before it is cut on a word. */
export const SUMMARY_SHOWN_MAX = 200;

/** The card's title: "Security fix for Flow". */
export function securityUpdateTitle(notice: SecurityUpdateNotice): string {
  return `Security fix for ${notice.packageName}`;
}

/** Where a non-global install lives: its agent's name, else its folder's last part. */
function placeOf(notice: SecurityUpdateNotice): string | undefined {
  if (notice.scope === 'global') return undefined;
  if (notice.agentName) return notice.agentName;
  const folder = notice.agentPath?.split(/[\\/]/).filter(Boolean).at(-1);
  return folder || undefined;
}

/** The meta line: "1.4.1 → 1.4.2", then " · in Kai" when the install isn't global. */
export function securityUpdateMeta(notice: SecurityUpdateNotice): string {
  const versions = `${notice.installedVersion} → ${notice.latestVersion}`;
  const place = placeOf(notice);
  return place ? `${versions} · in ${place}` : versions;
}

/**
 * The marketplace's summary, labelled as theirs: `garden-market says: "…"`.
 * The newest fix's summary with one, on one line, cut on a word at 200
 * characters. `undefined` when no fix carries one.
 */
export function securityUpdateSummary(notice: SecurityUpdateNotice): string | undefined {
  const summary = [...notice.securityFixes].reverse().find((fix) => fix.summary)?.summary;
  if (!summary) return undefined;
  const line = summary.replace(/\s+/g, ' ').trim();
  return `${notice.marketplace} says: “${cutOnWord(line, SUMMARY_SHOWN_MAX)}”`;
}

/** `text` whole when it fits under `max`, else cut at its last space before it, with "…". */
export function cutOnWord(text: string, max: number): string {
  const chars = [...text];
  // The server already cut at the cap, so text that reaches it was cut there.
  if (chars.length < max) return text;
  const head = chars.slice(0, max - 1).join('');
  const space = head.lastIndexOf(' ');
  return `${(space > max / 2 ? head.slice(0, space) : head).trimEnd()}…`;
}

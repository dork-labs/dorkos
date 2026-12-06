/**
 * The words of the Inbox's security-fix card (DOR-3069, designer spec §1).
 * The summary is the marketplace's own text, so it is always quoted and
 * named as theirs, and drawn as plain text.
 *
 * @module widgets/inbox-bell/lib/security-update-copy
 */
import type { SecurityUpdateNotice } from '@dorkos/shared/marketplace-schemas';
import { securityFixSummary } from '@/layers/entities/marketplace';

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
 * `undefined` when no fix carries one.
 */
export function securityUpdateSummary(notice: SecurityUpdateNotice): string | undefined {
  return securityFixSummary(notice.marketplace, notice.securityFixes);
}

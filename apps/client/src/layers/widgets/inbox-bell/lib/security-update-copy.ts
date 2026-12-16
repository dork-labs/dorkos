/**
 * The words of the Inbox's security-fix card (DOR-3069, designer spec §1).
 * The summary is the marketplace's own text, so it is always quoted and
 * named as theirs, and drawn as plain text.
 *
 * @module widgets/inbox-bell/lib/security-update-copy
 */
import {
  revealHiddenCharacters,
  type SecurityUpdateNotice,
} from '@dorkos/shared/marketplace-schemas';
import {
  formatCheckVersion,
  installationPlace,
  securityFixSummary,
} from '@/layers/features/marketplace';
import { humanizePackageName } from '@/layers/shared/lib';

/** A full commit SHA, which a version can be for a package that declares none. */
const COMMIT_RE = /^[0-9a-f]{40}$/;

/** The longest version the card shows before it is cut, as the notice's own (`SHOWN_MAX`). */
const SHOWN_MAX = 64;

/**
 * A version as the Installed tab writes it: `v1.4.2`, or a short commit. It
 * is the marketplace's own text, so hidden characters are written out and a
 * long one is cut, as the notice that raised the card shows it.
 */
export function shownVersion(version: string): string {
  const formatted = formatCheckVersion(version, COMMIT_RE.test(version) ? 'commit' : undefined);
  const revealed = [...revealHiddenCharacters(formatted)];
  return revealed.length > SHOWN_MAX
    ? `${revealed.slice(0, SHOWN_MAX).join('')}…`
    : revealed.join('');
}

/** The package as every other surface names it: "Code Reviewer", never `code-reviewer`. */
export function shownPackageName(notice: SecurityUpdateNotice): string {
  return humanizePackageName(notice.packageName);
}

/** The card's title: "Security fix for Code Reviewer". */
export function securityUpdateTitle(notice: SecurityUpdateNotice): string {
  return `Security fix for ${shownPackageName(notice)}`;
}

/** The meta line: "v1.4.1 → v1.4.2", then " · in Kai" when the install isn't global. */
export function securityUpdateMeta(notice: SecurityUpdateNotice): string {
  const versions = `${shownVersion(notice.installedVersion)} → ${shownVersion(notice.latestVersion)}`;
  const place = installationPlace(notice);
  return place ? `${versions} · in ${place}` : versions;
}

/**
 * The marketplace's summary, labelled as theirs: `garden-market says: "…"`.
 * `undefined` when no fix carries one.
 */
export function securityUpdateSummary(notice: SecurityUpdateNotice): string | undefined {
  return securityFixSummary(notice.marketplace, notice.securityFixes);
}

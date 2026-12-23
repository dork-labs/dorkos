/**
 * How an update's approval row says it is an update (DOR-4984): the version
 * the person last allowed, and what the new version asks for beyond it.
 *
 * Before this, an update whose files an approved update had already carried
 * (DOR-4987) but which asked to reach more read like a brand-new app: "Turn on
 * Flow? You installed the flow plugin from …". The row now says "v1.2.0 →
 * v1.3.0. It now also wants to connect to api.example.com."
 *
 * @module services/extensions/pin/update-approval-words
 */
import { gt as semverGt, valid as semverValid } from 'semver';
import { contributionWords, type ExtensionRecord } from '@dorkos/extension-api';
import type { ExtensionApprovalAdditions } from '@dorkos/shared/extension-approval-schemas';
import { namesThisCopy, type ExtensionApprovals } from '../extension-load-policy.js';

/** The longest a version may be inside a row: the manifest's author wrote it. */
const VERSION_MAX_LENGTH = 20;

/** The most hosts or programs one sentence names before "and N more". */
const NAMED_ITEMS = 3;

/**
 * Cut the author's text to a length a row can hold.
 *
 * @param text - The text.
 * @param max - The longest it may be.
 */
export function cut(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1).trimEnd()}…` : trimmed;
}

/**
 * Cut a version to a length a row can hold.
 *
 * @param version - The manifest version.
 */
function cappedVersion(version: string): string {
  return cut(version, VERSION_MAX_LENGTH);
}

/**
 * The changed files as the why line names them: the first three, then how
 * many more. Names only, each capped, never contents; a file inside the
 * extension's own folder is named from there (`index.ts`, not the plugin path).
 *
 * @param files - The changed paths, sorted.
 * @param id - The extension id, whose folder prefix is dropped.
 */
export function changedFilesList(files: readonly string[], id: string): string {
  if (files.length === 0) return '';
  const own = `.dork/extensions/${id}/`;
  const shown = files
    .slice(0, NAMED_ITEMS)
    .map((file) => cut(file.startsWith(own) ? file.slice(own.length) : file, 40));
  const more = files.length - shown.length;
  return `: ${shown.join(', ')}${more > 0 ? `, and ${more} more` : ''}`;
}

/**
 * The version a person last allowed for this very copy, when the copy on disk
 * now is a newer one: read from the stored approval (`personApprovedVersion`).
 * After an update a person approved on its card, that is the version from
 * before the update (DOR-5660). Null on a first ask, for another copy that only shares the approved origin
 * (it asks in its own words, DOR-4895), for an approval given before versions
 * were recorded, and when the version did not go up: the same version, a
 * downgrade, or one that is not a version at all.
 *
 * @param record - The extension record.
 * @param extensions - `config.extensions`.
 */
export function approvedVersionBefore(
  record: ExtensionRecord,
  extensions: ExtensionApprovals
): string | null {
  if (!namesThisCopy(record, extensions)) return null;
  const approved = extensions.approvedSources?.[record.id]?.personApprovedVersion;
  return approved ? newerThan(approved, record.manifest.version) : null;
}

/**
 * The earlier version, capped, when `now` is a newer version than it; null
 * for the same version, a downgrade, or either one not being a version. The
 * one rule every path that names an update uses.
 *
 * @param earlier - The version approved.
 * @param now - The version on disk now.
 */
export function newerThan(earlier: string, now: string): string | null {
  if (!semverValid(earlier) || !semverValid(now)) return null;
  return semverGt(now, earlier) ? cappedVersion(earlier) : null;
}

/**
 * Join phrases plainly: "a", "a and b", "a, b, and c".
 *
 * @param parts - The phrases, in order.
 */
export function joinPlainly(parts: readonly string[]): string {
  if (parts.length <= 1) return parts[0] ?? '';
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}`;
}

/**
 * Hosts or programs as one list: the first three, then how many more. Each is
 * the author's text, so each is capped.
 *
 * @param items - The hosts or programs.
 */
function named(items: readonly string[]): string {
  const shown = items.slice(0, NAMED_ITEMS).map((item) => cut(item, 40));
  const more = items.length - shown.length;
  return more > 0 ? `${shown.join(', ')}, and ${more} more` : joinPlainly(shown);
}

/**
 * What a new version asks for beyond the last approval, as one sentence in
 * the words the card's own lines use ("Now also wants to connect to: …"), or
 * null when it asks for nothing more.
 *
 * @param added - The server's `added` for the copy.
 */
export function alsoWantsSentence(added: ExtensionApprovalAdditions | null): string | null {
  if (!added) return null;
  const parts = [
    added.runtime ? 'run inside DorkOS with full access' : null,
    added.net.length > 0 ? `connect to ${named(added.net)}` : null,
    added.run.length > 0 ? `run ${named(added.run)}` : null,
    added.agents ? 'message your agents' : null,
    (added.apps ?? []).length > 0 ? 'use other apps' : null,
    (added.slots ?? []).length > 0
      ? `show ${joinPlainly(contributionWords(added.slots ?? []))}`
      : null,
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? `It now also wants to ${joinPlainly(parts)}.` : null;
}

/**
 * A version as a person reads it: `v1.2.0`. The `v` is added only before a
 * digit, since some manifests already carry one; the Marketplace's own rows
 * read the same way.
 *
 * @param version - The manifest version.
 */
function versionLabel(version: string): string {
  return /^\d/.test(version) ? `v${version}` : version;
}

/**
 * The opening of an update's row: "v1.2.0 → v1.3.0." The title already says
 * it is an update, so the line does not say it again (designer, DOR-4984).
 *
 * @param from - The version the person last allowed, capped.
 * @param to - The version on disk now.
 */
export function updatedSentence(from: string, to: string): string {
  return `${versionLabel(from)} → ${versionLabel(cappedVersion(to))}.`;
}

/**
 * Where DorkOS keeps what it wrote into each install's record (DOR-4015).
 *
 * An install's record (`.dork/installed-files.json`) sits in the install's own
 * folder, written there by the transaction so one atomic rename keeps record
 * and files together. A folder can also arrive from elsewhere, a cloned or
 * synced project for one, with a record nobody here wrote. So when DorkOS
 * installs or updates a package it anchors the record it staged, in its own
 * protected folder (`{dorkHome}/marketplace/`, `PERSON_ONLY_DATA_PATHS`), keyed
 * by the install folder's real path. A reader that grants something on the
 * record's word (an "Allow all" set, `extension-approval-set.ts`) trusts only
 * a record that matches.
 *
 * The anchor covers what a set decides on: which mini app manifests
 * (`.dork/extensions/<id>/extension.json`) the record lists with which hashes,
 * and whether it was rebuilt by guessing (`inferred`). DorkOS's own
 * bookkeeping rewrites (saved copies, unproven files, a strict rebuild) leave
 * those alone, so they keep the anchor; any change to them breaks it.
 *
 * A set vouches for each member's manifest only; its code is held to the
 * digest the person approves for that member, as before.
 *
 * Fails closed: no anchor, a different record, a moved folder, an install
 * folder that is itself a link, or a crash before anchoring all read as no
 * record, which costs a set and never an approval.
 *
 * An install made before anchors has none. A project install is anchored the
 * first time it is read, only while its whole folder still hashes to the
 * digest the installer stored outside the project (`project-install-index.ts`)
 * and every file its record lists is on disk with the recorded bytes; a global
 * install waits for its next install or update.
 *
 * @module services/marketplace/lib/records/record-anchors
 */
import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { withFileLock } from '@dorkos/shared/atomic-write';
import type { Logger } from '@dorkos/shared/logger';
import { coveredTreeOf, installFolderDigest } from '../install-digest.js';
import { forgetProjectInstall, readProjectInstalls } from '../project-install-index.js';
import {
  isProvenPackageFile,
  parseInstalledFiles,
  readInstalledFilesText,
  type InstalledFiles,
} from './installed-files.js';

/** The anchors, one per install folder. */
interface AnchorsFile {
  version: 1;
  /** Install folder's real path → {@link anchorOf} of the record DorkOS wrote. */
  anchors: Record<string, string>;
}

/**
 * A mini app's manifest, as a record lists it. A folder whose name starts
 * with a dot is never one: the folder digest skips `.git`, so such a folder
 * could be planted without changing it.
 */
const MANIFEST_PATH = /^\.dork\/extensions\/[^/.][^/]*\/extension\.json$/;

/** Where the anchors live, in DorkOS's own protected folder. */
function anchorsPath(dorkHome: string): string {
  return path.join(dorkHome, 'marketplace', 'record-anchors.json');
}

/**
 * What an anchor holds for a record: the hash of the mini app manifests it
 * lists, with their hashes, and whether it was inferred.
 *
 * @param record - The record.
 */
function anchorOf(record: InstalledFiles): string {
  const manifests = Object.entries(record.files)
    .filter(([rel]) => MANIFEST_PATH.test(rel))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const text = JSON.stringify({ inferred: record.inferred === true, manifests });
  return `sha256:${createHash('sha256').update(text).digest('hex')}`;
}

/**
 * The key for an install folder: its real path, or `null` when the folder is
 * itself a link (such a folder is never anchored) or is missing.
 *
 * @param root - The install folder.
 */
async function anchorKeyOf(root: string): Promise<string | null> {
  try {
    if ((await lstat(root)).isSymbolicLink()) return null;
    return await realpath(root);
  } catch {
    return null;
  }
}

/** The anchors on disk; none when the file is missing or unreadable. */
async function readAnchors(dorkHome: string): Promise<AnchorsFile> {
  try {
    const parsed = JSON.parse(await readFile(anchorsPath(dorkHome), 'utf-8')) as AnchorsFile;
    if (parsed?.version === 1 && parsed.anchors && typeof parsed.anchors === 'object')
      return parsed;
  } catch {
    // Missing or unreadable: no anchors, so every record fails closed.
  }
  return { version: 1, anchors: {} };
}

/**
 * Set or clear one anchor under the file's lock. With `onlyIfAbsent`, an
 * anchor written meanwhile (an install landing) is kept.
 */
async function updateAnchor(
  dorkHome: string,
  key: string,
  anchor: string | null,
  onlyIfAbsent = false
): Promise<void> {
  const file = anchorsPath(dorkHome);
  await withFileLock(file, async (write) => {
    const current = await readAnchors(dorkHome);
    if (onlyIfAbsent && current.anchors[key] !== undefined) return;
    if (anchor === null) delete current.anchors[key];
    else current.anchors[key] = anchor;
    await write(`${JSON.stringify(current, null, 2)}\n`);
  });
}

/**
 * Anchor the record an install or update staged, once it has landed at
 * `root`. Takes the record the transaction wrote, never the file on disk
 * afterwards, which anything with write access could have replaced.
 *
 * @param dorkHome - DorkOS's data folder.
 * @param root - The install folder.
 * @param record - The record the transaction wrote into the staged tree.
 */
export async function anchorInstalledRecord(
  dorkHome: string,
  root: string,
  record: InstalledFiles
): Promise<void> {
  const key = await anchorKeyOf(root);
  if (key !== null) await updateAnchor(dorkHome, key, anchorOf(record));
}

/**
 * Forget what DorkOS knew about an install that is gone: its anchor first,
 * then a project install's entry in the index. A folder written at the same
 * path later inherits neither.
 *
 * @param dorkHome - DorkOS's data folder.
 * @param root - The removed install folder.
 */
export async function forgetInstallTrust(dorkHome: string, root: string): Promise<void> {
  // The folder is usually gone by now: its parent's real path names it.
  const parent = await realpath(path.dirname(root)).catch(() => path.dirname(path.resolve(root)));
  await updateAnchor(dorkHome, path.join(parent, path.basename(root)), null);
  await forgetProjectInstall(dorkHome, root);
}

/**
 * Forget the anchors of install folders that are gone, as the cache sweep
 * finds them (`package-cache-retention.ts`).
 *
 * @param dorkHome - DorkOS's data folder.
 * @param roots - The gone install folders.
 */
export async function forgetAnchors(dorkHome: string, roots: readonly string[]): Promise<void> {
  for (const root of roots) {
    const parent = await realpath(path.dirname(root)).catch(() => path.dirname(path.resolve(root)));
    await updateAnchor(dorkHome, path.join(parent, path.basename(root)), null);
  }
}

/**
 * Whether a project install made before anchors is still exactly what the
 * installer staged: the folder digest it stored outside the project matches
 * now (the digest leaves the record out), and every file the record lists is
 * on disk with its recorded bytes, so the record names nothing that is not there.
 */
async function isUntouchedProjectInstall(
  dorkHome: string,
  key: string,
  record: InstalledFiles
): Promise<boolean> {
  const installs = await readProjectInstalls(dorkHome).catch(() => []);
  for (const install of installs) {
    if (!install.installDigest) continue;
    if ((await anchorKeyOf(install.installRoot)) !== key) continue;
    const live = await installFolderDigest(key);
    if (live.kind !== 'digest' || live.digest !== install.installDigest) return false;
    // Every recorded file must be one the digest covers (it skips `.git` and
    // runtime state) and be on disk with the recorded bytes.
    const covered = new Set((await coveredTreeOf(key))?.files.map((file) => file.rel) ?? []);
    for (const rel of Object.keys(record.files)) {
      if (!covered.has(rel) || !(await isProvenPackageFile(key, rel, record))) return false;
    }
    return true;
  }
  return false;
}

/**
 * An install folder's record, only when it matches what DorkOS anchored. A
 * project install made before anchors is anchored here while untouched.
 * `null` otherwise.
 *
 * @param dorkHome - DorkOS's data folder.
 * @param root - The install folder.
 * @param logger - Optional; told why an unusable record was ignored.
 * @internal Exported for testing.
 */
export async function readAnchoredInstalledFiles(
  dorkHome: string,
  root: string,
  logger?: Logger
): Promise<InstalledFiles | null> {
  const key = await anchorKeyOf(root);
  if (key === null) return null;
  const text = await readInstalledFilesText(root);
  const record = text === null ? null : parseInstalledFiles(text, root, logger);
  if (record === null) return null;
  const anchor = (await readAnchors(dorkHome)).anchors[key];
  if (anchor !== undefined) return anchor === anchorOf(record) ? record : null;
  if (!(await isUntouchedProjectInstall(dorkHome, key, record))) return null;
  await updateAnchor(dorkHome, key, anchorOf(record), true);
  return record;
}

/**
 * Whether the install DorkOS recorded at `root` put this file there: the
 * anchored record ({@link readAnchoredInstalledFiles}) lists it, it is not a
 * record rebuilt by guessing (`inferred`), and the file is reached through
 * real folders with the bytes recorded. Only a mini app's manifest
 * (`.dork/extensions/<id>/extension.json`) can be vouched for this way.
 *
 * @param dorkHome - DorkOS's data folder.
 * @param root - The install folder.
 * @param relPath - The manifest, relative to `root`, in `/` form.
 */
export async function isAnchoredPackageFile(
  dorkHome: string,
  root: string,
  relPath: string
): Promise<boolean> {
  if (!MANIFEST_PATH.test(relPath)) return false;
  const installed = await readAnchoredInstalledFiles(dorkHome, root);
  if (!installed || installed.inferred) return false;
  return isProvenPackageFile(root, relPath, installed);
}

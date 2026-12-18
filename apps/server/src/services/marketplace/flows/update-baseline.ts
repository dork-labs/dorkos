/**
 * The installed side of an update check: what the installed copy declares,
 * read only when its integrity check vouches for it, so an update card can say
 * what a new version adds and never trusts a copy an agent rewrote.
 *
 * @module services/marketplace/flows/update-baseline
 */
import { AGENT_IDENTITY_FILES, EFFECT_BEARING_PATHS } from '@dorkos/marketplace';
import {
  MARKETPLACE_FILE_LIST_CAP,
  type MarketplaceFileChanges,
} from '@dorkos/shared/approval-schemas';
import {
  revealHiddenCharacters,
  vouchesForFile,
  type InstallIntegrity,
} from '@dorkos/shared/marketplace-schemas';
import { readNpmDependencies, type NpmDependency } from '../lib/npm-dependencies.js';
import { OWNED_PATH_CANDIDATES, readInstalledFiles } from '../lib/records/installed-files.js';
import { appReachOf, type AppReach } from '../preview/app-reach.js';

/** Each app on both sides of an update, by id, as the card compares them (DOR-4852). */
export interface AppReachPair {
  installed: Record<string, AppReach>;
  next: Record<string, AppReach>;
}

/** What the installed copy declares, each part set only when vouched for. */
export interface InstalledSide {
  /** Its npm libraries, when its integrity vouches for its `package.json` (DOR-2393). */
  installedNpmDependencies?: NpmDependency[];
  /** Each app on both sides, when its files are exactly what was installed (DOR-4852). */
  appReach?: AppReachPair;
  /** Which files the new version adds, changes and removes, on the same condition. */
  fileChanges?: MarketplaceFileChanges;
}

/** The staged new version's files, as its content hash read them. */
export interface StagedFiles {
  files: readonly { rel: string; sha256: string }[];
}

/** What the update installs that the installed-files record leaves out. */
export interface CompareOptions {
  /** A project install that leaves the package's apps out (DOR-3539). */
  omitApps?: boolean;
  /** An agent package, whose identity files are the agent's own, not recorded. */
  agent?: boolean;
}

/** Whether a path is at or under `prefix`. */
const isAtOrUnder = (rel: string, prefix: string): boolean =>
  rel === prefix || rel.startsWith(`${prefix}/`);

/**
 * Compare the installed copy's record of its files with the staged new
 * version's files, leaving out what the record never holds: what npm writes,
 * an agent's identity files, and apps a project install leaves out. Every list
 * is capped, what is past the cap is counted, and every path shows its hidden
 * characters, so no path can pass for another on the card.
 *
 * @param installed - Path to `sha256:<hex>`, from the installed-files record.
 * @param staged - The new version's files, as its content hash read them.
 * @param options - What this install leaves out.
 * @internal Exported for testing.
 */
export function compareFiles(
  installed: Readonly<Record<string, string>>,
  staged: StagedFiles['files'],
  options: CompareOptions = {}
): MarketplaceFileChanges {
  const left = [
    ...OWNED_PATH_CANDIDATES,
    ...(options.agent ? AGENT_IDENTITY_FILES : []),
    ...(options.omitApps ? [EFFECT_BEARING_PATHS.extensions] : []),
  ];
  const kept = (rel: string) => !left.some((prefix) => isAtOrUnder(rel, prefix));
  const next = new Map(staged.filter((f) => kept(f.rel)).map((f) => [f.rel, f.sha256]));
  const added: string[] = [];
  const changed: string[] = [];
  for (const [rel, sha256] of next) {
    const was = installed[rel];
    if (was === undefined) added.push(rel);
    else if (was !== `sha256:${sha256}`) changed.push(rel);
  }
  const removed = Object.keys(installed).filter((rel) => kept(rel) && !next.has(rel));
  const cap = (list: string[]) =>
    list.sort().slice(0, MARKETPLACE_FILE_LIST_CAP).map(revealHiddenCharacters);
  const lists = { added: cap(added), changed: cap(changed), removed: cap(removed) };
  const total = added.length + changed.length + removed.length;
  const shown = lists.added.length + lists.changed.length + lists.removed.length;
  return { ...lists, more: total - shown };
}

/**
 * Read the installed side of one update check.
 *
 * @param installPath - The installation's root.
 * @param packagePath - The staged new version.
 * @param staged - The staged version's files, from the content hash's own walk.
 * @param verified - The installation's integrity check, `undefined` when it did not answer.
 * @param options - What this install leaves out.
 */
export async function readInstalledSide(
  installPath: string,
  packagePath: string,
  staged: Promise<StagedFiles>,
  verified: Promise<InstallIntegrity | undefined>,
  options: CompareOptions = {}
): Promise<InstalledSide> {
  const integrity = await verified;
  const libraries = vouchesForFile(integrity, EFFECT_BEARING_PATHS.npmManifest)
    ? { installedNpmDependencies: await readNpmDependencies(installPath) }
    : {};
  if (integrity?.status !== 'clean' || integrity.truncated === true) return libraries;
  try {
    const [record, files, installed, next] = await Promise.all([
      readInstalledFiles(installPath),
      staged,
      appReachOf(installPath),
      appReachOf(packagePath),
    ]);
    if (!record) return libraries;
    return {
      ...libraries,
      appReach: { installed, next },
      fileChanges: compareFiles(record.files, files.files, options),
    };
  } catch {
    // Unreadable now: the card lists every app whole, as for an unvouched copy.
    return libraries;
  }
}

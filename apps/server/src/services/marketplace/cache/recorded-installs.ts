/**
 * What installations record, read strictly, for the package cache's retention
 * sweep (`package-cache-retention.ts`, DOR-2249). The sweep deletes whatever
 * this does not return, so anything it cannot read throws rather than
 * shrinking the answer.
 *
 * @module services/marketplace/cache/recorded-installs
 */
import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isRealCommitSha } from '@dorkos/marketplace';
import { isInstallSiblingName } from '@dorkos/shared/marketplace-schemas';
import { readInstallMetadataStrict } from '../installed-metadata.js';
import type { AgentScopeRef } from '../installed-scanner.js';
import { installRootsUnder, projectScopeRoot } from '../lib/install-roots.js';
import {
  existence,
  readProjectInstalls,
  type ProjectInstallRecord,
} from '../lib/project-install-index.js';

/** The tree one installation records it was installed from. */
export interface RecordedTree {
  /** The package name the sidecar records (the manifest's). */
  name: string;
  /** The full commit id it was fetched at. */
  commitSha: string;
  /**
   * The subfolder it was fetched from (`sourceKey.subpath`; `''` for the whole
   * repository). Absent when the sidecar has no source key (written before
   * DOR-2244), which then protects every entry at the commit.
   */
  subpath?: string;
}

/**
 * The sweep could not read everything installs record, so it removed
 * nothing. `where` names the folder or file, for the server log.
 */
export class UnreadableInstallsError extends Error {
  /** A plain sentence fragment for people: what could not be read, and why when it is simple. */
  readonly reason: string;

  /**
   * Build the error for one unreadable place.
   *
   * @param where - The folder or file that could not be read.
   * @param cause - Why, when there is an underlying error.
   */
  constructor(
    readonly where: string,
    cause?: unknown
  ) {
    super(
      `Couldn't read ${where}${cause === undefined ? '' : `: ${cause instanceof Error ? cause.message : String(cause)}`}`
    );
    this.name = 'UnreadableInstallsError';
    this.reason = `couldn't read ${where}${typeof cause === 'string' ? ` (${cause})` : ''}`;
    if (cause !== undefined) this.cause = cause;
  }
}

/** What {@link listRecordedTrees} found. */
export interface RecordedInstalls {
  /** The tree every readable or recorded installation records. */
  trees: RecordedTree[];
  /** Project-install records whose install is verifiably gone (uninstalled). */
  goneProjectInstalls: ProjectInstallRecord[];
}

/**
 * Everything installations record, read strictly: the global install roots,
 * every registered agent's project, and every project install the installer
 * recorded (`lib/project-install-index.ts`, which also covers folders that are
 * not, or are no longer, registered agents).
 *
 * The sweep deletes whatever this does not return, so doubt must throw, never
 * shrink the answer. It throws {@link UnreadableInstallsError} when:
 * - the agent registry is unavailable (`agents` is `undefined`);
 * - a registered agent's project folder is missing (an unplugged drive looks
 *   exactly like this);
 * - an install root or a sidecar exists but cannot be read, or a sidecar or
 *   the project-install index cannot be parsed.
 *
 * A folder that does not exist is simply empty. A recorded project install
 * that cannot be reached is protected by its record; one whose project folder
 * exists but whose install folder does not was uninstalled, and is returned
 * in `goneProjectInstalls` so its record can be dropped.
 *
 * @param dorkHome - Resolved DorkOS data directory.
 * @param agents - Registered agents, or `undefined` when the registry is unavailable.
 */
export async function listRecordedTrees(
  dorkHome: string,
  agents: AgentScopeRef[] | undefined
): Promise<RecordedInstalls> {
  if (agents === undefined) throw new UnreadableInstallsError('the agent registry');
  const trees: RecordedTree[] = [];
  const goneProjectInstalls: ProjectInstallRecord[] = [];

  await scanScopeStrict(dorkHome, trees);

  for (const agent of agents) {
    if (!(await isExisting(agent.projectPath))) {
      throw new UnreadableInstallsError(agent.projectPath, 'the folder is missing');
    }
    await scanScopeStrict(projectScopeRoot(agent.projectPath), trees);
  }

  let records: ProjectInstallRecord[];
  try {
    records = await readProjectInstalls(dorkHome);
  } catch (err) {
    throw new UnreadableInstallsError(join(dorkHome, 'marketplace', 'project-installs.json'), err);
  }
  for (const record of records) {
    const recordedTree: RecordedTree | null = isRealCommitSha(record.commitSha)
      ? {
          name: record.name,
          commitSha: record.commitSha,
          ...(record.subpath !== undefined && { subpath: record.subpath }),
        }
      : null;
    const installPresent = await existence(record.installRoot);
    if (installPresent === 'present') {
      // The sidecar is the fresher truth; the record stands in if it is absent.
      const fromSidecar = await readTreeStrict(record.installRoot);
      const tree = fromSidecar === undefined ? recordedTree : fromSidecar;
      if (tree) trees.push(tree);
    } else if (
      installPresent === 'missing' &&
      (await existence(record.projectPath)) === 'present'
    ) {
      goneProjectInstalls.push(record);
    } else if (recordedTree) {
      // Unreachable (a drive not plugged in, a folder we may not read): keep
      // protecting what it recorded.
      trees.push(recordedTree);
    }
  }

  return { trees, goneProjectInstalls };
}

/**
 * Add the tree of every install under one scope root, strictly.
 *
 * @internal
 */
async function scanScopeStrict(scopeRoot: string, trees: RecordedTree[]): Promise<void> {
  for (const { dir } of installRootsUnder(scopeRoot)) {
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') continue;
      throw new UnreadableInstallsError(dir, err);
    }
    for (const entry of entries) {
      // The install engine's own siblings (a crash-left backup, DOR-2273) are
      // bookkeeping, not installs: a half-written one must not pause cleanup,
      // and one that is restored is read as an install from then on.
      if (!entry.isDirectory() || isInstallSiblingName(entry.name)) continue;
      const tree = await readTreeStrict(join(dir, entry.name));
      if (tree) trees.push(tree);
    }
  }
}

/**
 * The tree one install's sidecar records: `undefined` when there is no
 * sidecar, `null` when it records no real commit.
 *
 * @throws {UnreadableInstallsError} When the sidecar exists but cannot be
 *   read or parsed.
 * @internal
 */
async function readTreeStrict(installRoot: string): Promise<RecordedTree | null | undefined> {
  let metadata;
  try {
    metadata = await readInstallMetadataStrict(installRoot);
  } catch (err) {
    throw new UnreadableInstallsError(installRoot, err);
  }
  if (metadata === null) return undefined;
  if (!isRealCommitSha(metadata.commitSha)) return null;
  return {
    name: metadata.name,
    commitSha: metadata.commitSha,
    ...(metadata.sourceKey !== undefined && { subpath: metadata.sourceKey.subpath }),
  };
}

/**
 * True only when `target` verifiably exists.
 *
 * @internal
 */
async function isExisting(target: string): Promise<boolean> {
  const found = await existence(target);
  if (found === 'unknown') throw new UnreadableInstallsError(target);
  return found === 'present';
}

/**
 * Which folders may become an agent's home (DOR-4102).
 *
 * Claude Code reads `CLAUDE.md` and `AGENTS.md` from an agent's folder and
 * from every folder above it. Making an agent in DorkOS's data folder, in the
 * bare `agents` or `workspaces` folder inside it (or the ones the person set
 * instead), or in the home folder (or any folder above that) writes those
 * instruction files where every other agent's turns read them. So none of
 * those may be an agent's folder; a folder inside `agents`, like
 * `agents/<name>`, still may.
 *
 * @module lib/fs/agent-folder
 */
import path from 'path';
import { configManager } from '../../services/core/config-manager.js';
import { resolveAgentsDirectory } from '../agents-home.js';
import {
  expandTilde,
  resolveAgentsRoot,
  resolveCanonicalPath,
  validateBoundaryOrDorkHome,
} from '../boundary.js';

/** The sentence a refused agent folder is answered with. */
export const UNFIT_AGENT_FOLDER_MESSAGE =
  'Every agent shares that folder. Pick a folder of the agent’s own.';

/**
 * A folder refused as an agent's home: shared by every agent's instructions.
 * Its own class, not a `BoundaryError`: the folder may well be in bounds, and
 * each caller answers it apart from an out-of-bounds refusal.
 */
export class UnfitAgentFolderError extends Error {
  /** The refusal's code, as callers answer it. */
  readonly code = 'UNFIT_AGENT_FOLDER';

  constructor() {
    super(UNFIT_AGENT_FOLDER_MESSAGE);
    this.name = 'UnfitAgentFolderError';
  }
}

/**
 * The folders the person set that hold every agent: where new agents land and,
 * when set, where workspace checkouts live. Before config loads (a bare test
 * harness), the agents folder is the default one.
 */
function configuredSharedFolders(): string[] {
  const agents = configManager?.get('agents');
  const rootPath = configManager?.get('workspace')?.rootPath;
  return [resolveAgentsDirectory(agents?.defaultDirectory), ...(rootPath ? [rootPath] : [])];
}

/**
 * Whether a canonical folder may not be an agent's home: the data folder, its
 * bare `agents` or `workspaces` folder, any folder in `alsoShared`, the home
 * folder, or any folder above the home folder. Every one is real-pathed, so a
 * symlinked `agents` folder is matched by where it points. Exact matches only,
 * so `agents/<name>` stays allowed.
 *
 * @param resolved - The folder, already real-pathed (symlinks and `..` resolved).
 * @param alsoShared - Folders the person set that hold every agent, such as a
 *   configured agents or workspaces folder.
 * @internal Exported for testing.
 */
export async function isUnfitAgentFolder(
  resolved: string,
  alsoShared: readonly string[] = []
): Promise<boolean> {
  const agentsRoot = await resolveAgentsRoot();
  const data = path.dirname(agentsRoot);
  const shared = [data, agentsRoot, path.join(data, 'workspaces'), ...alsoShared];
  // A configured folder that can't be resolved (unreadable, under a file) is
  // compared as spelled: it must never block every other folder.
  const real = await Promise.all(
    shared.map((folder) =>
      resolveCanonicalPath(folder).catch(() => path.resolve(expandTilde(folder)))
    )
  );
  // Realpath fixes the case of a folder that exists, but keeps the typed case
  // past the last one that does: `<data>/Workspaces` must still match a
  // `workspaces` folder not made yet, where the disk ignores case.
  const fold = foldsCase() ? (p: string) => p.toLowerCase() : (p: string) => p;
  if (real.some((folder) => fold(folder) === fold(resolved))) return true;
  const fromHere = path.relative(fold(resolved), fold(await resolveCanonicalPath('~')));
  // '' is the home folder itself; no leading '..' means the home folder sits inside it.
  return !path.isAbsolute(fromHere) && fromHere !== '..' && !fromHere.startsWith('..' + path.sep);
}

/** Whether this computer's disks ignore case by default (macOS and Windows). */
function foldsCase(): boolean {
  return process.platform === 'darwin' || process.platform === 'win32';
}

/**
 * Whether a folder, as asked for, may not be an agent's home, against the
 * configured shared folders: {@link isUnfitAgentFolder} for a caller holding a
 * path, not a real path, such as discovery adopting a manifest it found.
 *
 * @param folder - The folder (absolute or tilde-prefixed).
 */
export async function isUnfitAgentFolderPath(folder: string): Promise<boolean> {
  const real = await resolveCanonicalPath(folder).catch(() => path.resolve(expandTilde(folder)));
  return isUnfitAgentFolder(real, configuredSharedFolders());
}

/**
 * {@link validateBoundaryOrDorkHome} for a folder about to become an agent's
 * home, which first refuses a folder every agent's instructions share, so that
 * refusal says why even where the boundary would also refuse it.
 *
 * @param userPath - The folder asked for (absolute or tilde-prefixed).
 * @param alsoShared - Folders that hold every agent; the configured ones by default.
 * @returns The canonical folder.
 * @throws UnfitAgentFolderError for a shared folder; BoundaryError outside the boundary.
 */
export async function validateAgentFolder(
  userPath: string,
  alsoShared: readonly string[] = configuredSharedFolders()
): Promise<string> {
  if (await isUnfitAgentFolder(await resolveCanonicalPath(userPath), alsoShared)) {
    throw new UnfitAgentFolderError();
  }
  return validateBoundaryOrDorkHome(userPath);
}

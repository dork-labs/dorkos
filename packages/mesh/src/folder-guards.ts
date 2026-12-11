/**
 * Folders that never become an agent's home, whatever manifest they hold:
 * a room's files, and a folder the host says every agent shares (DOR-4102).
 *
 * @module mesh/folder-guards
 */
import path from 'path';
import { realpathSync } from 'fs';

/** What the guards read: the host's settings for both refusals. */
export interface FolderGuardOptions {
  /**
   * A room's files (`{dorkHome}/rooms`), when the host has rooms. Nothing under
   * it registers — see {@link isInsideRoomFiles}.
   */
  roomFilesDir?: string;
  /**
   * Whether a folder is one every agent's instructions are read from (the data
   * folder, its bare `agents` or `workspaces` folder, the home folder or above),
   * so no manifest there is adopted. The host decides; absent, none is.
   */
  isSharedFolder?: (projectPath: string) => boolean | Promise<boolean>;
}

/**
 * Whether `projectPath` is inside a room's files, where no agent may register.
 *
 * A room repo is shared by every member and written by the server; its main
 * checkout and each agent's worktree of it are working copies, not homes. A
 * `.dork/agent.json` committed there — by an agent, a person or an import — is
 * just a file, and registering it would let a room's content decide who an
 * agent is (spec `agent-home-desk` I2, §3.3).
 *
 * @param projectPath - The candidate's directory.
 * @param deps - The guard settings (for the configured rooms directory).
 */
export function isInsideRoomFiles(projectPath: string, deps: FolderGuardOptions): boolean {
  const rooms = deps.roomFilesDir;
  if (!rooms) return false;
  // Lexically AND through real paths: a symlink pointing into a room's repo
  // is that repo, and a rooms folder reached by another spelling is the same
  // folder. Either match refuses.
  return (
    isWithin(path.resolve(rooms), path.resolve(projectPath)) ||
    isWithin(realPathOr(rooms), realPathOr(projectPath))
  );
}

/**
 * Whether `projectPath` is a folder every agent shares, so a manifest found
 * there is never adopted (DOR-4102). A host check that throws counts as yes:
 * an unknown is not a folder to hand an identity to.
 *
 * @param projectPath - The candidate's directory.
 * @param deps - The guard settings (for the host's check).
 */
export async function isSharedAgentFolder(
  projectPath: string,
  deps: FolderGuardOptions
): Promise<boolean> {
  if (!deps.isSharedFolder) return false;
  try {
    return await deps.isSharedFolder(projectPath);
  } catch {
    return true;
  }
}

function isWithin(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** The real path, or the lexical one for a path that does not exist (yet). */
function realPathOr(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

/** Thrown when a registration names a folder inside a room's files. */
export class InsideRoomFilesError extends Error {
  /** The refusal reason, for callers that branch on it. */
  readonly reason = 'inside-room-files' as const;

  constructor(projectPath: string) {
    super(
      `Refusing to register ${projectPath}: it is inside a room's files, and a room's folder is ` +
        `never an agent's home.`
    );
    this.name = 'InsideRoomFilesError';
  }
}

/** Thrown when a registration would adopt a manifest in a folder every agent shares. */
export class SharedAgentFolderError extends Error {
  /** The refusal reason, for callers that branch on it. */
  readonly reason = 'shared-folder' as const;

  constructor(projectPath: string) {
    super(`Refusing to register ${projectPath}: every agent shares that folder.`);
    this.name = 'SharedAgentFolderError';
  }
}

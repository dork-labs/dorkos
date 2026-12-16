/**
 * The folders a held Codex turn may not write (DOR-5023): every dev-linked folder and every
 * agent's mini apps folder, whose code runs with no click. A held turn is one under a ceiling, or
 * one that read words from someone other than the owner (the outsider mark or the outside-words
 * note), the one test Claude Code and OpenCode read too (`folderHold`).
 *
 * Two layers. The turn's named filesystem profile lists each folder as read-only when the turn is
 * held at launch (`protected-profile.ts`), which holds for the shell and for Codex's own writes
 * alike, and gives a held turn standing in one no workspace writes; the profile is fixed for the
 * turn. A file change Codex asks to approve is checked again
 * here, at the card and at the answer, with the hold read live, and a path in one of these folders
 * is never approved for the rest of the session, since a later turn may be held. Each refusal is
 * recorded in Activity with the hold that applied.
 *
 * @module services/runtimes/codex/policy/held-folders
 */
import fs from 'node:fs';
import path from 'node:path';
import type { AgentRegistryPort, MessageOpts } from '@dorkos/shared/agent-runtime';
import { logError, logger } from '../../../../lib/logger.js';
import { heldRefusalReason, recordRuntimeRefusal } from '../../claude-code/audit-tool-hooks.js';
import { isInsideAnyFolder } from '../../claude-code/folder-settings/agent-extensions-deny.js';
import {
  folderHold,
  heldFolderNames,
  type FolderHold,
  type HeldFolders,
} from '../../claude-code/folder-settings/dev-link-deny.js';

/** One turn's held-only folders and a live reading of its hold, for file-change approvals. */
export interface CodexHeldWrites {
  /**
   * Every spelling of each held-only folder, read when the turn launched; `undefined` when they
   * could not be read, and then every path counts as one.
   */
  readonly folders: Omit<HeldFolders, 'heldBy'> | undefined;
  /** What holds the turn now, or `undefined` when nothing does. */
  holdNow(): FolderHold | undefined;
  /** Record a refused call in Activity, naming the hold. */
  record(call: { toolCallId: string; toolName: string; input: unknown }, heldBy: FolderHold): void;
}

/** The turn a launch resolves its tools for. */
export interface CodexLaunchTurn {
  /** The turn runs at Full. */
  readonly full: boolean;
  /** The DorkOS session. */
  readonly sessionId: string;
  /** The turn's options: its ceiling, and who the turn is for. */
  readonly opts?: MessageOpts;
}

/**
 * The held-only folders for one turn, and the folders its profile lists as read-only: every
 * existing spelling when the turn is held at launch, none otherwise.
 *
 * @param turn - The launching turn.
 * @param cwd - The turn's folder.
 * @param home - The turn's agent home, when it runs as one.
 * @param mesh - The agent registry.
 * @param dorkHome - DorkOS's data directory.
 */
export async function codexHeldWrites(
  turn: CodexLaunchTurn,
  cwd: string,
  home: string | undefined,
  mesh: AgentRegistryPort | undefined,
  dorkHome: string
): Promise<{ heldWrites?: CodexHeldWrites; held?: string[] }> {
  const { sessionId, opts } = turn;
  const ceiling = opts?.permissionCeiling;
  const session = ceiling !== undefined ? { turnPermissionCeiling: ceiling } : {};
  const holdNow = () => folderHold(session, sessionId, home);
  let folders: CodexHeldWrites['folders'];
  try {
    folders = await heldFolderNames({ agentHome: home, registry: mesh, dorkHome });
  } catch (err) {
    // A held turn that cannot name its folders does not start. Any other turn runs with every
    // path counted as held-only: no session-wide yes anywhere, and a later hold refuses them all.
    if (holdNow() !== undefined) throw err;
    logger.warn('[codex] could not read the held-only folders', logError(err));
    folders = undefined;
  }
  const heldWrites: CodexHeldWrites = {
    folders,
    holdNow,
    record: (call, heldBy) =>
      recordRuntimeRefusal('codex', { ...opts, sessionId, cwd }, call, heldRefusalReason(heldBy)),
  };
  if (!folders || holdNow() === undefined) return { heldWrites };
  // The profile can list only folders that exist (Linux refuses a missing target at launch), and a
  // held turn must not create one. So a missing mini apps folder is made first, empty, wherever
  // its agent's `.dork` folder exists. A dev link's folders exist while it runs anything, and its
  // slot sits in a plugins folder every turn's profile already keeps read-only.
  for (const folder of [...folders.ownMiniApps, ...folders.otherMiniApps]) makeEmptyFolder(folder);
  const held = [...folders.devLinks, ...folders.ownMiniApps, ...folders.otherMiniApps].filter(
    (folder) => fs.existsSync(folder)
  );
  return { heldWrites, held: [...new Set(held)] };
}

/**
 * Make `folder`, empty, when its parent exists and it does not. A parent that is missing too
 * leaves it missing; any other failure stops the launch rather than leave it creatable.
 */
function makeEmptyFolder(folder: string): void {
  try {
    fs.mkdirSync(folder);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'EEXIST' && code !== 'ENOENT') throw err;
  }
}

/**
 * Whether any of `paths` is in a held-only folder, relative ones measured from `cwd`, as written
 * or through its real path. A path with a `..` step counts too: it is measured as text, but the
 * disk climbs from wherever a link in front of it leads. Every path counts when the folders are
 * unknown.
 *
 * @param cwd - The folder relative paths start from.
 * @param paths - The paths a file change touches.
 * @param folders - The held-only folders.
 */
export function touchesHeldFolder(
  cwd: string,
  paths: readonly string[],
  folders: CodexHeldWrites['folders']
): boolean {
  if (!folders) return true;
  const all = [...folders.devLinks, ...folders.ownMiniApps, ...folders.otherMiniApps];
  return paths.some(
    (file) => file.split(/[\\/]/).includes('..') || isInsideAnyFolder(path.resolve(cwd, file), all)
  );
}

/**
 * The folders a held turn may not write, for a runtime with no hooks of its own (DOR-5023):
 * OpenCode and Doe. A held turn (one under a ceiling, or that read words from someone other than
 * the owner) may not change a dev-linked folder or a mini apps folder, whose code runs with no
 * click. Claude Code holds the same rule through its hooks (`claude-code/folder-settings`).
 *
 * @module services/runtimes/shared/policy/held-folders
 */
import path from 'node:path';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { ceilingOnlyKeyRecord } from '@dorkos/shared/permission-semantics';
import type { ProtectedPathRoots } from '../../../core/protected-paths/protected-path-check.js';
import {
  isInsideAnyFolder,
  ownExtensionsReadOnlyMessage,
} from '../../claude-code/folder-settings/agent-extensions-deny.js';
import {
  devLinkReadOnlyMessage,
  folderHold,
  heldShellFolders,
  type HeldFolders,
} from '../../claude-code/folder-settings/dev-link-deny.js';
import { SHELL_WRITE_DENY_REASON } from '../../claude-code/shell-guard/shell-path-guard.js';

/** A turn, as these checks know it: its chat, its run, and the ceiling it was sent with. */
interface HeldTurn {
  /** The DorkOS session. */
  sessionId: string;
  /** The run its rules object is held under (`MessageOpts.runId`); none held counts as marked. */
  runId: string | undefined;
  /** The ceiling the turn was sent with, when any. */
  permissionCeiling?: TurnPermissionCeiling;
}

/** The turn's ceiling and run, as the shared hold reads them. The key record alone holds nothing. */
function sessionOf(turn: HeldTurn): Parameters<typeof folderHold>[0] {
  const ceiling = turn.permissionCeiling;
  return {
    ...(ceiling && !ceilingOnlyKeyRecord(ceiling) ? { turnPermissionCeiling: ceiling } : {}),
    ...(turn.runId !== undefined ? { turnRunId: turn.runId } : {}),
  };
}

/**
 * The folders this turn may not write because it is held, or `undefined` when it isn't. Read at
 * each ask, so a mark that lands mid-turn, or a link made since, counts from the next one.
 *
 * The agent homes come from the turn's protected roots, taken when the turn starts: its own is
 * the one of its folders that is a registered home, and every registered home is another's. An
 * agent registered mid-turn counts from the next turn, as the file rules' launch snapshot does.
 *
 * @param turn - The turn's DorkOS session, its run and the ceiling it was sent with.
 * @param roots - The turn's protected roots: its folders, every agent home, DorkOS's data folder.
 */
export function turnHeldFolders(
  turn: HeldTurn,
  roots: ProtectedPathRoots
): Promise<HeldFolders | undefined> {
  return heldShellFolders({
    session: sessionOf(turn),
    sessionId: turn.sessionId,
    agentHome: ownHomeOf(roots),
    registry: {
      listWithPaths: () => roots.agentHomes.map((projectPath) => ({ projectPath })) as never,
    },
    dorkHome: roots.data,
  });
}

/**
 * Whether this turn is held ({@link turnHeldFolders} names folders for it), answered at once: a
 * caller that must not wait on an unheld turn asks this first.
 *
 * @param turn - The turn's DorkOS session, its run and the ceiling it was sent with.
 */
export function turnIsHeld(turn: HeldTurn): boolean {
  return folderHold(sessionOf(turn), turn.sessionId) !== undefined;
}

/** The turn's own agent home: the one of its folders that is a registered home. */
function ownHomeOf(roots: ProtectedPathRoots): string | undefined {
  return roots.agentFolders.find((folder) => roots.agentHomes.includes(folder));
}

/**
 * The refusal for a held turn's file write into a held-only folder, or `undefined` when none of
 * `files` lands in one. The words are the ones Claude Code's file tools give for the same folder.
 *
 * @param files - The paths the write names, relative ones measured from `base`.
 * @param base - The folder relative paths are measured from.
 * @param folders - The folders this turn may not write.
 */
export function heldWriteRefusal(
  files: readonly string[],
  base: string,
  folders: HeldFolders
): string | undefined {
  const resolved = files.map((file) => path.resolve(base, file));
  const inside = (names: readonly string[]) =>
    resolved.some((file) => isInsideAnyFolder(file, names));
  if (inside(folders.devLinks)) return devLinkReadOnlyMessage();
  if (inside(folders.ownMiniApps)) return ownExtensionsReadOnlyMessage();
  return inside(folders.otherMiniApps) ? SHELL_WRITE_DENY_REASON : undefined;
}

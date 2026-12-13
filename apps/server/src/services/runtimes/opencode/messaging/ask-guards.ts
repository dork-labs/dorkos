/**
 * What an OpenCode ask meets before folder grants and the mode's auto-approve: the shell's own
 * checks (the protected-files list, DOR-4522, then installed packages' guards, DOR-4379), and the
 * folders a held turn may not write (DOR-5023).
 *
 * A held turn (one under a ceiling, or that read words from someone other than the owner) may not
 * change a dev-linked folder or a mini apps folder, whose code runs with no click. Claude Code
 * refuses that through its hooks; OpenCode has none, but every `edit` and `bash` ask reaches
 * DorkOS, so it is refused here, in every mode, Full included. Each refusal is recorded in
 * Activity with the hold that applied. The shell's check reads command text, so it is best effort
 * (`shell-path-guard.ts` names its limits).
 *
 * @module services/runtimes/opencode/messaging/ask-guards
 */
import { realpathSync } from 'node:fs';
import path from 'node:path';
import type { ApprovalEvent } from '@dorkos/shared/types';
import { logger, logError } from '../../../../lib/logger.js';
import type { ProtectedPathRoots } from '../../../core/protected-paths/protected-path-check.js';
import { checkShellCommand } from '../../shared/policy/package-hooks.js';
import { checkShellProtectedWrites } from '../../shared/policy/shell-protected-writes.js';
import { heldRefusalReason, recordRuntimeRefusal } from '../../claude-code/audit-tool-hooks.js';
import { isInsideAnyFolder } from '../../claude-code/folder-settings/agent-extensions-deny.js';
import {
  devLinkReadOnlyMessage,
  heldShellFolders,
  type FolderHold,
  type HeldFolders,
} from '../../claude-code/folder-settings/dev-link-deny.js';
import { ownExtensionsReadOnlyMessage } from '../../claude-code/folder-settings/agent-extensions-deny.js';
import { SHELL_WRITE_DENY_REASON } from '../../claude-code/shell-guard/shell-path-guard.js';
import { askedPaths } from './protected-files.js';
import type { ApprovalGateDeps, ApprovalRouting } from './approvals.js';

/**
 * The folders this turn may not write because it is held, or `undefined` when it isn't. Read at
 * each ask, so a mark that lands mid-turn, or a link made since, counts from the next one.
 *
 * The agent homes come from the turn's protected roots, taken when the turn starts: its own is
 * the one of its folders that is a registered home, and every registered home is another's. An
 * agent registered mid-turn counts from the next turn, as the file rules' launch snapshot does.
 *
 * @param turn - The turn's routing: its session and ceiling.
 * @param roots - The turn's protected roots: its folders, every agent home, DorkOS's data folder.
 */
export function turnHeldFolders(
  turn: Pick<ApprovalRouting, 'sessionId' | 'permissionCeiling'>,
  roots: ProtectedPathRoots
): Promise<HeldFolders | undefined> {
  return heldShellFolders({
    session: turn.permissionCeiling ? { turnPermissionCeiling: turn.permissionCeiling } : {},
    sessionId: turn.sessionId,
    agentHome: roots.agentFolders.find((folder) => roots.agentHomes.includes(folder)),
    registry: {
      listWithPaths: () => roots.agentHomes.map((projectPath) => ({ projectPath })) as never,
    },
    dorkHome: roots.data,
  });
}

/**
 * The refusal for a held turn's `edit` ask into a held-only folder, or `undefined` when it names
 * none. The words are the ones Claude Code's file tools give for the same folder.
 *
 * @param turn - The turn's routing, for the folder relative paths are measured from.
 * @param approval - The mapped ask.
 * @param folders - The folders this turn may not write.
 */
export function heldEditRefusal(
  turn: Pick<ApprovalRouting, 'cwd' | 'directory'>,
  approval: Pick<ApprovalEvent, 'toolName' | 'input'>,
  folders: HeldFolders
): string | undefined {
  if (approval.toolName !== 'edit') return undefined;
  let paths: string[] | null;
  try {
    paths = askedPaths(JSON.parse(approval.input) as Record<string, unknown>);
  } catch {
    paths = null;
  }
  // A malformed edit ask is the protected-files check's to refuse; it names nothing here.
  const base = turn.directory || turn.cwd;
  const files = (paths ?? []).map((file) => path.resolve(base, file));
  const inside = (names: readonly string[]) => files.some((file) => isInsideAnyFolder(file, names));
  if (inside(folders.devLinks)) return devLinkReadOnlyMessage();
  if (inside(folders.ownMiniApps)) return ownExtensionsReadOnlyMessage();
  return inside(folders.otherMiniApps) ? SHELL_WRITE_DENY_REASON : undefined;
}

/**
 * Records a held turn's refused ask in Activity, as `refused`, naming the hold that applied.
 *
 * @param turn - The turn's routing: session, folder and agent.
 * @param approval - The refused ask.
 * @param heldBy - What held the turn.
 */
export function recordHeldRefusal(
  turn: ApprovalRouting,
  approval: Pick<ApprovalEvent, 'toolCallId' | 'toolName' | 'input'>,
  heldBy: FolderHold
): void {
  // Filed under the tool call's own id, as the stream later reports it, so the call is recorded
  // once: the ask's id is OpenCode's permission id. A child session's ask keeps the ask's id.
  const askedIn = turn.permissions.pendingPermissionSessions.get(approval.toolCallId);
  const callId =
    askedIn === undefined || askedIn === turn.ocSessionId
      ? turn.permissions.permissionCallIds?.get(approval.toolCallId)
      : undefined;
  const call = { ...approval, toolCallId: callId ?? approval.toolCallId };
  recordRuntimeRefusal('opencode', turn, call, heldRefusalReason(heldBy));
}

/**
 * Check one `bash` ask: the protected-files list first, at every level
 * (`shell-protected-writes.ts`, DOR-4522), then the installed packages' own
 * shell guards (DOR-4379).
 *
 * The command rides the ask's `metadata.command`. One that names none is
 * refused at Full, and when a package's shell check applies (see
 * `checkShellCommand`); a check that throws is refused too.
 *
 * @param deps - The runtime state, for the live permission mode
 * @param turn - The turn's routing: session and working directory
 * @param approval - The mapped `bash` ask
 * @param check - The turn's protected roots, whether the ask runs at Full, whether it gets a card,
 *   and the folders a held turn may not write
 */
export async function shellGuardVerdict(
  deps: ApprovalGateDeps,
  turn: ApprovalRouting,
  approval: ApprovalEvent,
  check: {
    roots: ProtectedPathRoots;
    full: boolean;
    raisesCard: boolean;
    heldFolders?: HeldFolders;
  }
): Promise<{ allowed: true } | { allowed: false; reason: string; reasonType: string }> {
  let command: string | undefined;
  let start: string | null = null;
  try {
    const parsed = JSON.parse(approval.input) as { command?: unknown; dorkosWorkdir?: unknown };
    command = typeof parsed.command === 'string' ? parsed.command : undefined;
    start = shellStartFolder(parsed, turn);
  } catch {
    command = undefined;
  }
  const listed = await checkShellProtectedWrites({
    command,
    start,
    raisesCard: check.raisesCard,
    roots: check.roots,
    full: check.full,
    ...(check.heldFolders ? { heldFolders: check.heldFolders } : {}),
    runtime: 'opencode',
    ...(deps.shellCheck ? { check: deps.shellCheck } : {}),
  });
  if (!listed.allowed && listed.held && check.heldFolders) {
    recordHeldRefusal(turn, approval, check.heldFolders.heldBy);
    return { allowed: false, reason: listed.reason, reasonType: 'held_folder' };
  }
  if (!listed.allowed) return { ...listed, reasonType: 'protected_path' };
  const permissionMode = deps.registry.get(turn.sessionId)?.permissionMode;
  try {
    const verdict = await checkShellCommand({
      runtime: 'opencode',
      cwd: turn.cwd,
      command,
      sessionId: turn.sessionId,
      ...(permissionMode !== undefined ? { permissionMode } : {}),
    });
    return verdict.allowed ? verdict : { ...verdict, reasonType: 'package_hook' };
  } catch (err) {
    logger.warn('[PackageHooks] OpenCode shell check failed', logError(err));
    return {
      allowed: false,
      reasonType: 'package_hook',
      reason: "DorkOS could not run this project's safety checks, so this command was blocked.",
    };
  }
}

/**
 * The folder an OpenCode `bash` call starts in: its `workdir` against the session's folder, as
 * OpenCode resolves it, or the session's folder when it names none. `null` when the call's own
 * input wasn't seen, so nothing says where it runs.
 *
 * @param input - The ask's input, as the event mapper wrote it.
 * @param input.dorkosWorkdir - The call's `workdir`; `null` for none; absent when unseen.
 * @param turn - The turn, for the session's folder.
 * @internal Exported for testing.
 */
export function shellStartFolder(
  input: { dorkosWorkdir?: unknown },
  turn: Pick<ApprovalRouting, 'cwd' | 'directory'>
): string | null {
  if (!('dorkosWorkdir' in input)) return null;
  const base = turn.directory || turn.cwd;
  const workdir = input.dorkosWorkdir;
  // OpenCode takes an empty `workdir` as none.
  if (workdir === null || workdir === '') return realFolder(base);
  return typeof workdir === 'string' ? realFolder(path.resolve(base, workdir)) : null;
}

/**
 * Where a folder really is, its links followed, since the shell runs there and `..` climbs from
 * there; as named when it isn't there yet (Security S1).
 */
function realFolder(folder: string): string {
  try {
    return realpathSync(folder);
  } catch {
    return folder;
  }
}

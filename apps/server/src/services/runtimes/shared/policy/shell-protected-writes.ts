/**
 * The shell's route to the protected-files list for OpenCode and Doe (DOR-4522), whose shells have
 * no other stop. Claude Code's shell guard checks the same list from its own hook (DOR-5469, M9),
 * and Codex's sandbox keeps its shell off it.
 *
 * Their file tools refuse the list (`opencode/messaging/protected-files.ts`, `doe/approvals.ts`).
 * Before this, a shell
 * command on OpenCode or Doe could write what their file tools refuse, at Full with no ask. Both
 * already pass every shell command through a check DorkOS owns, at every level: OpenCode's
 * `permission.asked` for `bash` (the sidecar is told to ask for every one) and Doe's approval
 * callback for `shell`. That check now calls {@link checkShellProtectedWrites} first.
 *
 * The reading is Claude Code's own shell guard (`claude-code/shell-guard/`), in its own process,
 * with the whole list on (`ShellGuardRoots.protectedWrites`): the agent setup files, browser
 * sign-in stores and the rest of the list's writes, at the levels the list gives. Reads are not
 * checked: at Full a shell reads what it names, the stated limit of that level, and below it the
 * person is asked about every command anyway.
 *
 * **A mitigation, not a boundary**, as for Claude Code: a path built while the command runs gets
 * through. Agents running as a separate OS user is the boundary (DOR-3053).
 *
 * @module services/runtimes/shared/policy/shell-protected-writes
 */
import { childEnvironment } from '../runtime-environment-config.js';
import { logger } from '../../../../lib/logger.js';
import type { ProtectedPathRoots } from '../../../core/protected-paths/protected-path-check.js';
import type { ShellChecker } from '../../claude-code/shell-guard/guard-host.js';
import { goingOnWithoutCheck, guardHost } from '../../claude-code/shell-guard/guard-service.js';
import { namesCookieStore } from '../../claude-code/shell-guard/cookie-store-writes.js';
import { namesProtectedWrite } from '../../claude-code/shell-guard/protected-writes.js';
import { namesSetup } from '../../claude-code/shell-guard/shell-check.js';
import { refusalWords } from '../../claude-code/shell-guard/refusal-words.js';
import type { HeldFolders } from '../../claude-code/folder-settings/dev-link-deny.js';
import type { HeldFolderKind } from '../../claude-code/folder-settings/held-folder-test.js';
import { heldFolderWords } from '../../claude-code/folder-settings/held-folder-words.js';
import { unreachableVerdict } from '../../claude-code/shell-guard/verdict.js';

/** The held-only folder kinds a refused write can name. */
const HELD_KINDS: readonly HeldFolderKind[] = ['dev-link', 'own-mini-apps', 'other-mini-apps'];

/** What the model is told when a shell write to a protected file is refused. */
const SHELL_PROTECTED_WRITE_REASON =
  'An agent’s shell can’t change a protected file, such as an installed package or DorkOS’s settings. Post the change for a person to apply.';

/** What the model is told when the command is too much to check, or the check broke on it. */
const SHELL_UNCHECKED_WRITE_REASON =
  'DorkOS could not check this command, so it did not run. If it is long or opens into many paths, split it into smaller commands.';

/** What the model is told when it can't be read exactly which file a command writes. */
const SHELL_UNCLEAR_WRITE_REASON =
  'DorkOS couldn’t tell which file this command writes, so it didn’t run. Write the path out in full, without variables or $(…).';

/** What the model is told at Full when the check didn't start: most often just load (DOR-4304). */
const SHELL_CHECK_DOWN_REASON =
  'DorkOS’s check on shell commands didn’t start in time, so this command did not run. Retry this exact command in a few seconds. Don’t reword it.';

/** What {@link checkShellProtectedWrites} decided. */
type ShellProtectedWriteVerdict =
  | { allowed: true }
  | {
      allowed: false;
      reason: string;
      /** For a write into a folder a held turn may not write (DOR-5023): which one. */
      held?: HeldFolderKind;
    };

/** One shell command about to run. */
interface ShellProtectedWriteCheck {
  /** The command, as the runtime's ask carries it; anything but a string can't be read. */
  command: unknown;
  /** The turn's protected roots, with `cwd` the turn's folder. */
  roots: ProtectedPathRoots;
  /**
   * The folder this call starts in, when it isn't the turn's (OpenCode's `workdir`); `null` when
   * the runtime couldn't say, so a write to a relative path can't be read.
   */
  start?: string | null;
  /**
   * Whether this runtime, at this call's mode, puts the call to a person on a card. Below Full that
   * card is the only stop when no check runs, so without one the call is refused.
   */
  raisesCard: boolean;
  /** Whether the command runs at Full, its ceilings applied. */
  full: boolean;
  /** Which runtime asked, for the log line. */
  runtime: 'opencode' | 'doe';
  /** The folders this turn may not write because it is held (DOR-5023); left out when it isn't. */
  heldFolders?: HeldFolders;
  /** The guard's check (tests); the server's own otherwise. */
  check?: ShellChecker;
}

/**
 * Whether a shell command may run as far as the protected-files list goes. Fails closed at Full,
 * where nothing else stops it: a command that can't be read, a check that breaks and a check that
 * never started all refuse. Below Full, a command with no check to run goes on to the person's
 * card only when the runtime raises one at this mode, and only when it names no protected or
 * setup file; otherwise it is refused too.
 *
 * Never logs the command: it may hold a token.
 *
 * @param call - The command and its turn.
 */
export async function checkShellProtectedWrites(
  call: ShellProtectedWriteCheck
): Promise<ShellProtectedWriteVerdict> {
  const { command, roots, full, runtime } = call;
  const refuse = (reason: string, verdict: string): ShellProtectedWriteVerdict => {
    logger.info('[ShellGuard] refused a shell command', { runtime, verdict });
    return { allowed: false, reason };
  };
  // Below Full the person's card is the stop when nothing is checked: only when there is one.
  const toCard = (named: boolean): boolean => !full && call.raisesCard && !named;
  if (typeof command !== 'string') {
    return toCard(false) ? { allowed: true } : refuse(SHELL_UNCHECKED_WRITE_REASON, 'unreadable');
  }
  const check = call.check ?? ((...args) => guardHost().check(...args));
  let result: Awaited<ReturnType<ShellChecker>>;
  try {
    result = await check(
      command,
      {
        cwd: roots.cwd,
        ...(call.start !== undefined ? { start: call.start } : {}),
        dorkHome: roots.data,
        home: roots.home,
        accounts: roots.accounts,
        // The variables the agent's shell starts with (the sidecar and Doe's shell
        // inherit their turn's env); only names the command spells reach the guard.
        env: childEnvironment(runtime),
        agentHomes: () => roots.agentHomes,
        full,
        protectedWrites: true,
        // A write target the guard can't read exactly is refused (DOR-5469). Doe runs `/bin/sh`;
        // which shell OpenCode's `bash` tool runs isn't recorded, so its shell is unknown (Z1).
        unclearRefuses: true,
        shell: runtime === 'doe' ? 'sh' : 'unknown',
        ...(call.heldFolders ? { heldFolders: call.heldFolders } : {}),
      },
      false
    );
  } catch {
    result = { outcome: 'failed' };
  }
  if (result.outcome === 'unavailable') {
    if (full && goingOnWithoutCheck()) return { allowed: true };
    // Below Full, as Claude Code does: a command naming a protected or setup file never goes on.
    const named = namesSetup(command) || namesCookieStore(command) || namesProtectedWrite(command);
    if (toCard(named)) return { allowed: true };
    return refuse(SHELL_CHECK_DOWN_REASON, 'no-check');
  }
  if (result.outcome === 'failed') return refuse(SHELL_UNCHECKED_WRITE_REASON, 'failed');
  switch (result.write) {
    case 'none':
      return { allowed: true };
    case 'writes': {
      // A held-only folder gets the words the file tools give for it, and says which (DOR-5023).
      const held = HELD_KINDS.find((kind) => kind === result.about);
      const words = heldFolderWords(result.about) ?? refusalWords(result);
      const refused = refuse(words ?? SHELL_PROTECTED_WRITE_REASON, 'writes');
      return held && !refused.allowed ? { ...refused, held } : refused;
    }
    case 'unreadable':
      return refuse(SHELL_UNCHECKED_WRITE_REASON, 'unreadable');
    case 'unclear':
      return refuse(
        refusalWords(result) ?? SHELL_UNCLEAR_WRITE_REASON,
        `unclear/${result.why ?? 'unknown'}`
      );
    default:
      return unreachableVerdict(result.write);
  }
}

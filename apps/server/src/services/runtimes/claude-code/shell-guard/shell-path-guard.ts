/**
 * The shell's route to protected files (DOR-3300, part 2 of DOR-3299).
 *
 * Claude Code runs read-only shell commands (`grep -r`, `rg -uu`, `head`, `sed -n`) without asking,
 * and before `canUseTool` is ever called. So this is a `PreToolUse` hook, and it does two things:
 *
 * - **Reads ask.** Below Full, a command that names a protected read path that exists, or searches
 *   a folder that holds one, goes to a person (`ask`), also when chained after an allowed command.
 *   At Never ask the CLI turns that `ask` into a refusal. At Full nothing changes: `cat` still
 *   reads, the stated limit of that level.
 * - **Protected writes are refused.** At every level, a command that writes an agent's setup files
 *   (`AGENT_HOME_SELF_GRANT_PATHS` and the rest of its `.claude/`), or anything else on the
 *   protected-files list, is refused and audited: Claude Code's deny rules bind its file tools,
 *   never its shell (DOR-3300; the whole list since DOR-5469, Security M9). An agent a person
 *   opened its own folder to (`own-folder-open.ts`) may still write its own setup, except its
 *   `.dork/agent.json`. A script that only mentions such a file is not refused: a false refusal at
 *   Full has no way past it.
 * - **A write it can't read exactly is refused.** A write target built from something the reader
 *   can't know (`word-exactness.ts`) is refused, and the agent is told how to write it plainly
 *   (`refusal-words.ts`, DOR-5469).
 * - **Too much to read is refused too.** The reading happens in the guard's own process
 *   (`guard-host.ts`), on text an agent chose. A write past a cap, a timeout or a crash is refused
 *   at every level, so padding can't hide a write. A read past a cap asks.
 * - **No check at all never means no stop.** When the guard's process can't start, DorkOS can't read
 *   the command, and the server won't do that reading itself. Below Full, a command that names a
 *   setup file is refused and the rest ask. At Full the shell stops, unless a person chose to go on.
 *
 * **A mitigation, not a boundary.** This reads command text. It doesn't read a script file a
 * command runs, an interpreter's script past the few named calls that write (`script-writes.ts`),
 * a program it doesn't know writes, or a variable or function the person's shell startup files set
 * (Claude Code's shell snapshot can differ from the launch's environment). A path built in any of
 * those ways gets through; `shell-path-guard.test.ts` records such cases as the known limit. The
 * real boundary is agents running as a separate OS user (DOR-3053).
 *
 * @module services/runtimes/claude-code/shell-guard/shell-path-guard
 */
import type { HookCallback } from '@anthropic-ai/claude-agent-sdk';
import type { PermissionModeId } from '@dorkos/shared/schemas';
import { chosenFullAutonomy, gatePermissionMode, type CeilingedMode } from '../turn-permission.js';
import type { ShellChecker } from './guard-host.js';
import { namesSetup, type ShellGuardRoots } from './shell-check.js';
import type { FolderHold } from '../folder-settings/dev-link-deny.js';
import { heldFolderWords } from '../folder-settings/held-folder-words.js';
import { refusalWords } from './refusal-words.js';
import { unreachableVerdict, type ShellRefusalVerdict } from './verdict.js';
import type { UnclearWhy } from './word-exactness.js';

/** What the model is told when a shell read is put to a person. */
export const SHELL_READ_ASK_REASON =
  'This command reaches a protected file, so a person decides whether it runs.';

/** What the model is told when a shell write to setup files is refused. */
export const SHELL_WRITE_DENY_REASON =
  'An agent’s shell can’t change an agent’s setup files or another protected file, such as DorkOS’s settings. Post the change for a person to apply.';

/**
 * What the model is told when it can't be read exactly which file a command writes.
 *
 * @internal Exported for testing.
 */
export const SHELL_UNCLEAR_DENY_REASON =
  'DorkOS couldn’t tell which file this command writes, so it didn’t run. Write the path out in full, without variables or $(…).';

/** What the model is told when a command is too much to check. */
export const SHELL_UNREADABLE_DENY_REASON =
  'DorkOS could not check this command, so it did not run. If it is long or opens into many paths, split it into smaller commands.';

/**
 * What the model is told when the check didn't start. Under load that is most often just slow, so
 * the same command usually runs on a retry (DOR-4304). Reworded, it would be the same command.
 */
export const SHELL_NO_CHECK_REASON =
  'DorkOS’s check on shell commands didn’t start in time, so this command did not run. Retry this exact command in a few seconds. Don’t reword it.';

/**
 * What the model is told when the check still can't start, and a person has been told.
 *
 * @internal Exported for testing.
 */
export const SHELL_NO_CHECK_TOLD_REASON =
  'DorkOS still can’t check shell commands, so this command did not run. A person has been told. Retry this exact command later. Don’t reword it.';

/** What a person is asked when DorkOS has no check to run. */
export const SHELL_NO_CHECK_ASK_REASON =
  'DorkOS can’t check this command for protected files, so a person decides.';

/** The tools that take a shell command. */
export const SHELL_TOOLS: ReadonlySet<string> = new Set(['Bash', 'Monitor', 'PowerShell']);

/** Called with the shell call that was refused, and why. */
export type ShellRefusalRecorder = (call: {
  toolName: string;
  toolUseId: string;
  command: string;
  agentId?: string;
  verdict: ShellRefusalVerdict;
  /** For `unclear`: why, so the rate can be counted by reason. */
  why?: UnclearWhy;
  /** For a held-only folder: what held the turn (DOR-5023). */
  heldBy?: FolderHold;
}) => void;

/** What the hook needs beyond the session. */
export interface ShellGuardOptions {
  /** This launch's folders, read at each call. */
  roots: () => ShellGuardRoots | Promise<ShellGuardRoots>;
  /** Reads the command, in the guard's own process. */
  check: ShellChecker;
  /** Whether a person chose to go on at Full without the check, until restart. */
  goingOnWithoutCheck?: () => boolean;
  /** Writes the refused call to the audit log. */
  recordRefusal: ShellRefusalRecorder;
  /** The id the turn was sent under, where its rules object is held. */
  sessionId?: string;
  /** Reports what the hook decided. */
  log: {
    info(message: string, data: Record<string, unknown>): void;
    warn(message: string, data: Record<string, unknown>): void;
  };
}

/**
 * The hook. Read at call time from the session: a warm process serves many turns.
 *
 * @param session - The session's chosen mode and both ceilings.
 * @param options - The folders, the audit recorder and the log.
 */
export function createShellPathGuardHook(
  session: CeilingedMode<PermissionModeId>,
  options: ShellGuardOptions
): HookCallback {
  const { roots, check, goingOnWithoutCheck, recordRefusal, sessionId, log } = options;
  return async (hookInput) => {
    if (hookInput.hook_event_name !== 'PreToolUse') return {};
    if (!SHELL_TOOLS.has(hookInput.tool_name)) return {};
    const input = hookInput.tool_input as { command?: unknown } | null;
    const command = input?.command;
    if (typeof command !== 'string') return {};
    /** Refuse and audit. Never the command in the log: it may hold a token. */
    const refuse = (
      reason: string,
      verdict: ShellRefusalVerdict,
      why?: UnclearWhy,
      heldBy?: FolderHold
    ) => {
      log.info('[ShellGuard] refused a shell command', { verdict, ...(why ? { why } : {}) });
      recordRefusal({
        toolName: hookInput.tool_name,
        toolUseId: hookInput.tool_use_id,
        command,
        ...(hookInput.agent_id ? { agentId: hookInput.agent_id } : {}),
        verdict,
        ...(why ? { why } : {}),
        ...(heldBy ? { heldBy } : {}),
      });
      return decision('deny', reason);
    };
    // Claude Code's shell keeps a `cd` from one call to the next, so a relative path is measured
    // from the folder this call starts in. A call that doesn't say has none: its relative writes
    // can't be read, and never fall back to the turn's folder.
    const start = typeof hookInput.cwd === 'string' && hookInput.cwd ? hookInput.cwd : null;
    // At Full the shell reads what it names: the stated limit of that level.
    const runsAtFull = gatePermissionMode(session) === 'bypassPermissions';
    const full = chosenFullAutonomy(session, sessionId) || runsAtFull;
    let result: Awaited<ReturnType<ShellChecker>>;
    let where: ShellGuardRoots | undefined;
    try {
      // A browser sign-in store opens only at the level the command really runs at: a chat set to
      // Full whose turn a stranger's words started stays below Full for it (DOR-4136).
      where = await roots();
      result = await check(command, { ...where, start, full: runsAtFull }, !full);
    } catch (err) {
      // This is the only stop at Full, so a check that can't answer refuses (Security, #3487). Only
      // the error's name in the log: its message could carry a path from the command.
      log.warn('[ShellGuard] the check failed; refusing', {
        error: err instanceof Error ? err.name : 'unknown',
      });
      result = { outcome: 'failed' };
    }
    if (result.outcome === 'unavailable') {
      // Still a refusal: only the words change once a person has been told (DOR-4304).
      const noCheck = result.told ? SHELL_NO_CHECK_TOLD_REASON : SHELL_NO_CHECK_REASON;
      if (full) {
        return goingOnWithoutCheck?.() ? {} : refuse(noCheck, 'no-check');
      }
      if (namesSetup(command)) return refuse(noCheck, 'no-check');
      log.info('[ShellGuard] no check to run; asking', {});
      return decision('ask', SHELL_NO_CHECK_ASK_REASON);
    }
    if (result.outcome === 'failed') return refuse(SHELL_UNREADABLE_DENY_REASON, 'failed');
    switch (result.write) {
      case 'none':
        break;
      case 'writes':
        return refuse(
          heldFolderWords(result.about) ?? refusalWords(result) ?? SHELL_WRITE_DENY_REASON,
          'writes',
          undefined,
          heldFolderWords(result.about) !== undefined || result.about === 'other-mini-apps'
            ? where?.heldFolders?.heldBy
            : undefined
        );
      case 'unreadable':
        return refuse(SHELL_UNREADABLE_DENY_REASON, 'unreadable');
      case 'unclear':
        return refuse(refusalWords(result) ?? SHELL_UNCLEAR_DENY_REASON, 'unclear', result.why);
      default:
        return unreachableVerdict(result.write);
    }
    if (!result.reaches) return {};
    log.info('[ShellGuard] a shell command reaches a protected file; asking', {});
    return decision('ask', SHELL_READ_ASK_REASON);
  };
}

/** A `PreToolUse` answer. */
function decision(permissionDecision: 'ask' | 'deny', permissionDecisionReason: string) {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse' as const,
      permissionDecision,
      permissionDecisionReason,
    },
  };
}

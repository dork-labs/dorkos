/**
 * This computer's own answer about a file or folder a DorkOS tool call names,
 * asked before the permission gate (DOR-4060, spec `computer-side-starts-alone`
 * §5.11, C23b): a protected file is refused with no card, at every level.
 *
 * The disk is this computer's, so the check is too. The space's gate asks it
 * for each call it is about to gate, and Claude Code's `PreToolUse` hook asks it
 * before its own card. Startup fills it (`startup/runtimes/early-file-checks.ts`)
 * with one fixed list, so no check can be missing because nobody registered it.
 *
 * Nothing filled in means closed: each of the listed tools is refused.
 *
 * @module shared/early-file-checks
 */

/** The tools that name a file or folder on this computer: capability ids, and `session_start`. */
export const EARLY_FILE_CHECKED = [
  'session_start',
  'ui.control',
  'ui.read_canvas_document',
  'rooms.post',
] as const;

/** One tool whose files are checked before the gate. */
export type EarlyFileCheckedTool = (typeof EARLY_FILE_CHECKED)[number];

/** What a check knows about the caller, all of it from the surface, never the arguments. */
export interface EarlyFileCaller {
  /** The calling session, when the surface has one. */
  sessionId?: string;
  /** That session's folder, when the surface carries one. */
  cwd?: string;
  /** The calling agent's own home, when DorkOS verified one. */
  agentPath?: string;
}

/** Every listed tool's check: the sentence to refuse with, or `null` to let the call go on. */
export type EarlyFileChecks = Readonly<
  Record<EarlyFileCheckedTool, (input: unknown, caller: EarlyFileCaller) => string | null>
>;

let checks: EarlyFileChecks | undefined;

/**
 * Hand the checks in. Called once by each boot, before any runtime registers.
 *
 * @param next - Every listed tool's check; `undefined` takes them away.
 */
export function setEarlyFileChecks(next: EarlyFileChecks | undefined): void {
  checks = next;
}

/** Whether a tool is one of the listed ones. */
function isChecked(id: string): id is EarlyFileCheckedTool {
  return (EARLY_FILE_CHECKED as readonly string[]).includes(id);
}

/**
 * The sentence a call is refused with because of a file or folder on this computer, or `null`.
 * A check that throws lets the call on to its handler, which asks the same rule again.
 *
 * @param id - The capability id or MCP tool name.
 * @param input - The arguments.
 * @param caller - Who is calling.
 */
export function earlyFileRefusal(
  id: string,
  input: unknown,
  caller: EarlyFileCaller
): string | null {
  if (!isChecked(id)) return null;
  if (!checks) return 'DorkOS could not check the files this call names, so it did not run.';
  try {
    return checks[id](input, caller);
  } catch {
    return null;
  }
}

/**
 * The shell guard's answers, named once. Every place that reads one derives its type from these
 * lists and ends its branches in {@link unreachableVerdict}, so a new answer is a compile error
 * wherever it isn't handled yet.
 *
 * @module services/runtimes/claude-code/shell-guard/verdict
 */

/**
 * What the check says about a command's writes:
 *
 * - `writes`: it writes a protected path.
 * - `unreadable`: it is too long, or opens into too much, to tell.
 * - `unclear`: a word it writes to can't be read exactly (`word-exactness.ts`).
 * - `none`: it writes nothing protected.
 *
 * @internal Exported for testing.
 */
export const SHELL_WRITE_VERDICTS = ['writes', 'unreadable', 'unclear', 'none'] as const;

/** One of {@link SHELL_WRITE_VERDICTS}. */
export type ShellWriteVerdict = (typeof SHELL_WRITE_VERDICTS)[number];

/**
 * Why a shell command was refused: a write verdict other than `none`, `failed` when the check broke
 * on it, `no-check` when the check never started.
 *
 * @public Only its type is used. Awaiting Security on dropping the value (ask goes Dec 14; tracked in the DOR-4629 follow-ups issue). Remove this tag when they answer.
 */
export const SHELL_REFUSAL_VERDICTS = [
  'writes',
  'unreadable',
  'unclear',
  'failed',
  'no-check',
] as const;

/** One of {@link SHELL_REFUSAL_VERDICTS}. */
export type ShellRefusalVerdict = (typeof SHELL_REFUSAL_VERDICTS)[number];

/**
 * Whether a value from another process is a write verdict.
 *
 * @param value - Anything.
 */
export function isShellWriteVerdict(value: unknown): value is ShellWriteVerdict {
  return (SHELL_WRITE_VERDICTS as readonly unknown[]).includes(value);
}

/**
 * The end of an exhaustive branch over a verdict: unreachable while every value is handled.
 *
 * @param verdict - The value no branch took.
 */
export function unreachableVerdict(verdict: never): never {
  throw new Error(`Unhandled shell guard verdict: ${String(verdict)}`);
}

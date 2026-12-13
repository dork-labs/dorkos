/**
 * What a refused shell command tells the agent and the audit log (DOR-5469, Security's E2 and E4):
 * one fixed sentence per reason, so the agent knows how to go on, and the audit line names the
 * reason by a fixed category, so the refusal rate can be counted by why. Never the command or a
 * path.
 *
 * @module services/runtimes/claude-code/shell-guard/refusal-words
 */
import { unclearWriteDetail, type ShellCall } from './exact-targets.js';
import { checkShellCommand, type ShellCheckAnswer, type ShellGuardRoots } from './shell-check.js';
import type { ShellWriteVerdict } from './verdict.js';
import type { UnclearWhy } from './word-exactness.js';

/** What a refused write is about, when its words should say more than the reason does. */
type RefusalAbout = NonNullable<ShellCheckAnswer['about']>;

/** A refused write's reason in full: the verdict, why it is unclear, and what it is about. */
export interface RefusalDetail {
  write: ShellWriteVerdict;
  why?: UnclearWhy;
  about?: RefusalAbout;
}

/** DorkOS's own database, under its current and its old name, with `-wal` and `-shm`. */
const DATABASE = /(?:^|[/\s'"])dork[\w-]*\.db\b/;

/**
 * The detail behind a write verdict. With `unclearRefuses` on, a write the check found nothing in
 * is also put to the rule for words it can't read exactly (`exact-targets.ts`).
 *
 * @param command - The command line.
 * @param roots - This launch's folders.
 * @param write - What the write check answered.
 * @param call - What the runtime says about this call.
 * @internal Exported for testing.
 */
export function refusalDetail(
  command: string,
  roots: ShellGuardRoots,
  write: ShellWriteVerdict,
  call: ShellCall = { start: roots.start, shell: roots.shell ?? 'unknown' }
): RefusalDetail {
  if (write === 'writes' && roots.protectedWrites && DATABASE.test(command)) {
    return { write, about: 'database' };
  }
  if (write !== 'none' || !roots.unclearRefuses) return { write };
  let why: UnclearWhy | undefined;
  try {
    why = unclearWriteDetail(command, roots, call)?.why;
  } catch {
    // The rule never throws on a word; anything else it can't read is unclear too.
    why = 'unmodelled-form';
  }
  return why ? { write: 'unclear', why } : { write };
}

/** What the agent is told for each reason a write target is unclear, with how to go on. */
const UNCLEAR_WORDS: Readonly<Record<UnclearWhy, string>> = {
  'unknown-name':
    'DorkOS couldn’t tell which file this command writes: it uses a variable the command doesn’t set, so it didn’t run. Write the path out in full.',
  'set-at-run-time':
    'DorkOS couldn’t tell which file this command writes: a name in the path is set while the command runs, so it didn’t run. Write the path out in full.',
  'unmodelled-form':
    'DorkOS couldn’t tell which file this command writes: the path is built in a way DorkOS doesn’t read, so it didn’t run. Write the path out in full.',
  substitution:
    'DorkOS couldn’t tell which file this command writes: part of the path comes from another command, so it didn’t run. Run that command first, then write the path out in full.',
  'unclear-folder':
    'DorkOS couldn’t tell which folder this command writes from, so it didn’t run. Write the path in full, from the root.',
};

/**
 * What the agent is told for a write to DorkOS's own database.
 *
 * @internal Exported for testing.
 */
export const SHELL_DATABASE_WRITE_REASON =
  'An agent’s shell can’t open DorkOS’s database in a way that can change it, so this command didn’t run. To read it, use sqlite3 -readonly -safe <the database> "<your query>", which needs sqlite3 3.37 or later. To change it, use DorkOS’s own tools, or ask a person.';

/**
 * The words for a refused write that has a reason to say more about, or `undefined` for the
 * runtime's own words.
 *
 * @param detail - The refused write's detail.
 */
export function refusalWords(detail: RefusalDetail): string | undefined {
  if (detail.about === 'database') return SHELL_DATABASE_WRITE_REASON;
  if (detail.write === 'unclear' && detail.why) return UNCLEAR_WORDS[detail.why];
  return undefined;
}

/** The audit line's category for each reason, plain enough for a person reading the log. */
export const UNCLEAR_AUDIT_WORDS: Readonly<Record<UnclearWhy, string>> = {
  'unknown-name': 'a variable it doesn’t set',
  'set-at-run-time': 'a name set while it runs',
  'unmodelled-form': 'a path built in a way DorkOS doesn’t read',
  substitution: 'a path from another command',
  'unclear-folder': 'a folder it couldn’t tell',
};

/**
 * The whole check on one call: {@link checkShellCommand}, with the detail of a refused write.
 * What the guard's own process answers.
 *
 * @param command - The command line.
 * @param roots - This launch's folders.
 * @param reads - Whether to check reads too.
 */
export async function checkShellCall(
  command: string,
  roots: ShellGuardRoots,
  reads: boolean
): Promise<ShellCheckAnswer> {
  const answer = await checkShellCommand(command, roots, reads);
  const detail = refusalDetail(command, roots, answer.write);
  const { write, why } = detail;
  // A held-only folder (DOR-5023) says more than the database does: it is why the write was refused.
  const about = answer.about ?? detail.about;
  return { ...answer, write, ...(why ? { why } : {}), ...(about ? { about } : {}) };
}

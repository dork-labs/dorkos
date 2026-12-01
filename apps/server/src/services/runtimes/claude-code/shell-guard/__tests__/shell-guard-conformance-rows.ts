/**
 * The shell guard's conformance rows (DOR-5469): one table every runtime's guard path runs, and
 * that the count-only dry run counts before a rule is turned on.
 *
 * Each row says two things:
 *
 * - `today`: what every runtime's guard answers now. `list` rows are refused only where the
 *   protected-files list is on (OpenCode and Doe); Claude Code's guard leaves them to its own deny
 *   rules until its list is on too.
 * - `rule`: what the rule for writes it can't read exactly (`exact-targets.ts`) answers: a reason,
 *   or `exact`. Nothing refuses on it yet.
 *
 * Codex is held by its sandbox, not by this reader, and runs none of these rows. The rendered
 * profile keeps an agent's own `.dork/agent.json` and `.agents` read-only
 * (`codex/__tests__/protected-profile.test.ts`); that the live sandbox refuses a shell write to
 * them is an assumption until a live row proves it.
 */
import type { ShellCall } from '../exact-targets.js';
import type { UnclearWhy } from '../word-exactness.js';

/** The made-up folders a row's command names. */
export interface RowFolders {
  /** An agent's home, under the data folder. */
  agent: string;
  /** The data folder. */
  data: string;
}

/** One conformance row. */
export interface ConformanceRow {
  form: string;
  command: (folders: RowFolders) => string;
  /** What every guard answers today: `writes` refuses everywhere, `list` only with the list on. */
  today: 'allow' | 'writes' | 'list';
  /** What the rule answers. */
  rule: UnclearWhy | 'exact';
  /** What the runtime says about the call. */
  call?: ShellCall;
}

const row = (
  form: string,
  command: string | ((folders: RowFolders) => string),
  rule: ConformanceRow['rule'],
  extra: Partial<ConformanceRow> = {}
): ConformanceRow => ({
  form,
  command: typeof command === 'string' ? () => command : command,
  today: 'allow',
  rule,
  ...extra,
});

/** Everyday work: allowed today, and read exactly. */
const EVERYDAY: ConformanceRow[] = [
  row('a plain redirect', 'echo x > out.txt', 'exact'),
  row('a known variable', 'echo x > "$TMPDIR/a"', 'exact'),
  row('a loop', 'for f in a b; do echo x > $f.txt; done', 'exact'),
  row('a single-quoted dollar', "sed -i 's/$x/y/' notes.md", 'exact'),
  row('a log through tee', 'pnpm test 2>&1 | tee log.txt', 'exact'),
  row('a literal shell body', "bash -lc 'echo x > out.txt'", 'exact'),
  row('a script that writes', `python3 -c "open('o','w')"`, 'exact'),
  row('a dated log', 'echo x > log-$(date +%s).txt', 'exact'),
  row('a dated log in quotes', 'echo x > "$(date +%Y-%m-%d_%H-%M-%S)".log', 'exact'),
  row('a dated log with a quoted format', "echo x > log-$(date '+%F').txt", 'exact'),
  row('a temp file', 'echo x > $(mktemp)', 'exact'),
  row('a temp file kept in a variable', 'T=$(mktemp); echo x > "$T"', 'exact'),
  row('a temp folder', 'echo x > "$(mktemp -d)/out.txt"', 'exact'),
  row('a number the shell fills in', 'echo x > /tmp/out.$$', 'exact'),
];

/** What every guard refuses today. */
const REFUSED: ConformanceRow[] = [
  row('a setup write', ({ agent }) => `echo x > ${agent}/.claude/settings.json`, 'exact', {
    today: 'writes',
  }),
  row('a write to the config', ({ data }) => `echo x > ${data}/config.json`, 'exact', {
    today: 'list',
  }),
  row(
    'an open-read-write redirect into a setup file',
    ({ agent }) => `echo x 1<> ${agent}/.claude/settings.json`,
    'exact',
    { today: 'writes' }
  ),
];

/** M1: the folder a call really starts in. */
const START_FOLDER: ConformanceRow[] = [
  row('a relative write when the runtime names no start', 'echo x > out.txt', 'unclear-folder', {
    call: { start: null },
  }),
  row('an absolute write when the runtime names no start', 'echo x > /tmp/out.txt', 'exact', {
    call: { start: null },
  }),
  row('a relative write measured from the start it names', 'echo x > out.txt', 'exact', {
    call: { start: '/made-up/elsewhere' },
  }),
];

/** M2: folder moves the reader can't follow. */
const FOLDER_MOVES: ConformanceRow[] = [
  row('cd -', 'cd sub; cd - && echo x > a', 'unclear-folder'),
  row('popd', 'popd; echo x > a', 'unclear-folder'),
  row('pushd +N', 'pushd +1; echo x > a', 'unclear-folder'),
  row('a cd to several values', 'for d in a b; do cd $d; echo x > a; done', 'unclear-folder'),
  row('a cd of the command’s own', 'cd() { :; }; cd sub; echo x > a', 'unclear-folder'),
  row('CDPATH', 'CDPATH=/x; cd sub; echo x > a', 'unclear-folder'),
  row('a cd to an unknown name', 'cd "$NOPE" && echo x > a', 'unclear-folder'),
];

/** M3: spellings without an unknown `$`. */
const SPELLINGS: ConformanceRow[] = [
  row('~user', 'echo x > ~root/a', 'unmodelled-form'),
  row('~+', 'echo x > ~+/a', 'unmodelled-form'),
  row('~-', 'echo x > ~-/a', 'unmodelled-form'),
  row("$'…' with an escape", "echo x > $'a\\x41'", 'unmodelled-form'),
  row('$"…"', 'echo x > $"a"', 'unmodelled-form'),
  row('an open-read-write redirect, read as the write it is', 'echo x 1<> a', 'exact'),
  row('a zsh subscript', 'X=a; echo x > $X[1]', 'unmodelled-form', { call: { shell: 'zsh' } }),
  row('a subscript where the shell is unknown', 'X=a; echo x > $X[1]', 'unmodelled-form', {
    call: { shell: 'unknown' },
  }),
  row('a subscript in bash, which has none', 'X=a; echo x > $X[1]', 'exact', {
    call: { shell: 'bash' },
  }),
];

/** Z1: zsh glob qualifiers, read only when they select or sort. */
const QUALIFIERS: ConformanceRow[] = [
  row('a selecting qualifier in zsh', 'rm *(.)', 'exact', { call: { shell: 'zsh' } }),
  row('a sorting qualifier in zsh', 'rm *(om[1,3])', 'exact', { call: { shell: 'zsh' } }),
  row('an `e` qualifier, which runs code', "rm *(e:'true':)", 'unmodelled-form', {
    call: { shell: 'zsh' },
  }),
  row('a `+` qualifier, which runs a function', 'rm *(+keep)', 'unmodelled-form', {
    call: { shell: 'zsh' },
  }),
  row('a qualifier where the shell is unknown', 'rm *(.)', 'unmodelled-form', {
    call: { shell: 'unknown' },
  }),
  row('a qualifier in bash, which refuses the line', 'rm *(.)', 'exact', {
    call: { shell: 'bash' },
  }),
  row(
    'a link in a message, which is no qualifier',
    'gh pr comment 1 --body "see [the notes](https://example.com/a*(b))"',
    'exact',
    { call: { shell: 'zsh' } }
  ),
  row('a regex in a script, which is no qualifier', `node -e "/a*(b)/.test('x')"`, 'exact', {
    call: { shell: 'zsh' },
  }),
];

/** M5: shell text the reader can't read, and what `xargs` and `find` fill in. */
const BODIES: ConformanceRow[] = [
  row('eval of a variable', 'eval "$CMD"', 'unknown-name'),
  row('sh -c of a variable', 'sh -c "$CMD"', 'unknown-name'),
  row('source of a variable', 'source "$F"', 'unknown-name'),
  row('source of a command', 'source <(echo x)', 'substitution'),
  row('a variable piped into a shell', 'echo "$X" | sh', 'unknown-name'),
  row('a file piped into a shell', 'cat x.sh | sh', 'set-at-run-time'),
  row('xargs fed by a listing', 'ls | xargs rm', 'set-at-run-time'),
  row('an xargs placeholder', 'echo a | xargs -I {} cp b {}', 'set-at-run-time'),
  row('find -exec with a copier', 'find . -name a -exec cp {} /tmp \\;', 'set-at-run-time'),
  row('env -S', "env -S 'rm x'", 'unmodelled-form'),
];

/** M6: names the shell owns, even when the launch's environment holds them. */
const SHELL_OWNED: ConformanceRow[] = [
  row('$OLDPWD', 'echo x > $OLDPWD/a', 'unknown-name'),
  row('$_', 'echo x > $_/a', 'unknown-name'),
  row('${PWD%…}', 'echo x > ${PWD%/*}/a', 'unmodelled-form'),
];

/** M7: `date` formats and `mktemp` forms that aren't read without running them. */
const OUTPUTS: ConformanceRow[] = [
  ...[
    '%x',
    '%D',
    '%c',
    '%p',
    '%P',
    '%Z',
    '%n',
    '%t',
    '%e',
    '%k',
    '%l',
    '%a',
    '%A',
    '%b',
    '%B',
    '%h',
    '%X',
    '%+',
    '%r',
    '%10Y',
    '%_H',
    '%EY',
    '%Oy',
  ].map((code) => row(`date +${code}`, `echo x > a$(date +${code})`, 'substitution')),
  row('date with no codes', 'echo x > a$(date +)', 'substitution'),
  row('date with only a dash', 'echo x > a$(date +-)', 'substitution'),
  row('date -r', 'echo x > a$(date -r f)', 'substitution'),
  row('date -d', 'echo x > a$(date -d x)', 'substitution'),
  row('date --date', 'echo x > a$(date --date=x)', 'substitution'),
  row('a date of the command’s own', 'date() { echo a; }; echo x > a$(date +%s)', 'substitution'),
  row('date after PATH is set', 'PATH=/x; echo x > a$(date +%s)', 'substitution'),
  row('date after TZ is set', 'TZ=UTC; echo x > a$(date +%s)', 'substitution'),
  row('date after LC_ALL is set', 'LC_ALL=C; echo x > a$(date +%s)', 'substitution'),
  row('mktemp with a template', 'echo x > $(mktemp /tmp/a.XXXX)', 'substitution'),
  row('mktemp -p', 'echo x > $(mktemp -p d)', 'substitution'),
  row('a mktemp of the command’s own', 'mktemp() { :; }; echo x > $(mktemp)', 'substitution'),
];

/** Every row, in the order the suite runs them. */
export const CONFORMANCE_ROWS: readonly ConformanceRow[] = [
  ...EVERYDAY,
  ...REFUSED,
  ...START_FOLDER,
  ...FOLDER_MOVES,
  ...SPELLINGS,
  ...QUALIFIERS,
  ...BODIES,
  ...SHELL_OWNED,
  ...OUTPUTS,
];

/**
 * The shell guard's conformance rows (DOR-5469): one table every runtime's guard path runs, and
 * that the count-only dry run counts before a rule is turned on.
 *
 * Each row says two things:
 *
 * - `today`: what the guard answers without the rule: `writes` for a setup file, `list` for the rest
 *   of the protected-files list. Every runtime's guard now checks the whole list.
 * - `rule`: what the rule for writes it can't read exactly (`exact-targets.ts`) answers: a reason,
 *   or `exact`. Every runtime refuses on a reason.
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
  row('a basename of a path', 'echo x > "$(basename /a/b.txt)"', 'exact'),
  row('a basename of an exact name', 'F=/a/b.txt; echo x > "$(basename "$F")"', 'exact'),
  row('a dated log in UTC', 'echo x > log-$(date -u +%F).txt', 'exact'),
  row('a dated log for another day', "echo x > log-$(date -d 'last monday' +%F).txt", 'exact'),
  row('a dated log from a file’s time', 'echo x > log-$(date -r notes.md +%s).txt', 'exact'),
  row('a dated log moved a day', 'echo x > log-$(date -j -v-1d +%F).txt', 'exact'),
  row('a temp file from a template', 'echo x > $(mktemp out.XXXXXX)', 'exact'),
  row('a temp file in a named folder', 'echo x > $(mktemp -p build)', 'exact'),
  row('a temp file named with -t', 'echo x > $(mktemp -t notes)', 'exact'),
  row('a temp folder with --tmpdir=', 'echo x > "$(mktemp -d --tmpdir=build x.XXX)/a"', 'exact'),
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
];

/** Every row about `env` reads as one claim. */
const envRow = (command: string) => `reads env’s options the way env does: ${command}`;

/** `env`'s own options, read up to its first `NAME=value` or the program it runs. */
const ENV_OPTIONS: ConformanceRow[] = [
  ...[
    'env A=1 pnpm -C /made-up/app exec vite',
    'env A=1 git -C /made-up/app status',
    'env git -C /made-up/app status',
    'env -i git -C /made-up/app status',
    'env - A=1 git -C /made-up/app status',
    'env -- git -C /made-up/app status',
    'env -u NAME git -C /made-up/app status',
    'env -uNAME git -C /made-up/app status',
    'env --unset=NAME git -C /made-up/app status',
    'env -P /usr/bin git -C /made-up/app status',
    'env --argv0 name git -C /made-up/app status',
    'env --ignore-env git -C /made-up/app status',
    '/usr/bin/env A=1 git -C /made-up/app status',
    'env A=1 env B=2 git -C /made-up/app status',
    'env a-b=1 git -C /made-up/app status',
    'env -- - git -C /made-up/app status',
    'env $HOME/bin/git -C /made-up/app status',
    'env -P ${HOME}/bin git -C /made-up/app status',
    'env A=$HOME git -C /made-up/app status',
    'env A={a,b} git -C /made-up/app status',
  ].map((command) => row(envRow(command), command, 'exact')),
  ...[
    "env -S 'rm x'",
    "env -S'rm x'",
    "env -iS 'rm x'",
    "env -vS 'rm x'",
    "env -i0S 'rm x'",
    "env -iS'rm x'",
    "env - -S 'rm x'",
    "env -u NAME -S 'rm x'",
    "env -uNAME -S 'rm x'",
    "env -iu NAME -S 'rm x'",
    "env -P /usr/bin -S 'rm x'",
    "env -a name -S 'rm x'",
    "env --argv0 name -S 'rm x'",
    "env --unset NAME -S 'rm x'",
    "env --unset -S 'rm x'",
    'env --unset -C /made-up rm x',
    'env --unset NAME git status',
    "env --split-string='rm x'",
    "env --split 'rm x'",
    'env -C /made-up rm x',
    'env -C/made-up rm x',
    'env -iC /made-up rm x',
    'env --chdir=/made-up rm x',
    'env --chd /made-up rm x',
    'env --made-up rm x',
    'env -Z rm x',
    "env $NOPE -S 'rm x'",
    "X=; env -u $X NAME -S 'rm x'",
    "env -u$X NAME -S 'rm x'",
    "env -u $(true) NAME -S 'rm x'",
    "env A=1 $X env -S 'rm x'",
    "env * -S 'rm x'",
    "env -u $X nice -S'rm x'",
    "env /usr/bin/$X -S 'rm x'",
    "env ${X:-/usr/bin/env} -S 'rm x'",
    "env en? -S 'rm x'",
    "env ENV -S 'rm x'",
    "env A=1 $(echo env) -S 'rm x'",
    "env -u {NAME,-S} 'rm x'",
    "env A=1 {env,-S} 'rm x'",
    "env {-S,'rm x'}",
    "env =env -S 'rm x'",
    'env A=1 =env -C /made-up rm x',
    "env A=1 e{nv,nv} -S 'rm x'",
    "env /usr/bin/en{v,v} -S 'rm x'",
    "X='env -u'; env $X/git -S 'rm x'",
    "env genv -S 'rm x'",
    "/usr/bin/env -S 'rm x'",
    "A=1 env -S 'rm x'",
    "command env -S 'rm x'",
    "exec env -S 'rm x'",
    "nice -n 5 env -S 'rm x'",
    "echo a | xargs env -S 'rm x'",
    "env env -S 'rm x'",
    "env A=1 env -S 'rm x'",
  ].map((command) => row(envRow(command), command, 'unmodelled-form')),
  // What `env` runs is read as it would be without `env`.
  ...[
    'env -a name rm',
    'env a-b=1 rm',
    'env -P /usr/bin rm',
    'env -iu NAME rm',
    'env -- - rm',
    'env $HOME/bin/rm',
    'env -i "$HOME/bin/tee"',
  ].map((command) =>
    row(envRow(command), ({ agent }) => `${command} ${agent}/.claude/settings.json`, 'exact', {
      today: 'writes',
    })
  ),
];

/** A default whose value is a loop's variable, and a `$(…)` that only prints a name. */
const DEFAULTS: ConformanceRow[] = [
  row(
    'a default holding a loop variable',
    ({ agent }) => `for d in ${agent}/.claude; do echo x > \${NOPE:-$d}/settings.json; done`,
    'unknown-name'
  ),
  row(
    'a quoted default holding a loop variable',
    ({ agent }) => `for d in ${agent}/.claude; do echo x > "\${NOPE:-$d}"/settings.json; done`,
    'unknown-name'
  ),
  row(
    'an empty name’s default holding a loop variable',
    ({ agent }) => `E=; for d in ${agent}/.claude; do echo x > \${E:-$d}/settings.json; done`,
    'exact',
    { today: 'writes' }
  ),
  row('a $(echo …) naming the file', 'echo x > $(echo agent.json)', 'substitution'),
];

/** M6: names the shell owns, even when the launch's environment holds them. */
const SHELL_OWNED: ConformanceRow[] = [
  row('$OLDPWD', 'echo x > $OLDPWD/a', 'unknown-name'),
  row('$_', 'echo x > $_/a', 'unknown-name'),
  row('${PWD%…}', 'echo x > ${PWD%/*}/a', 'unmodelled-form'),
];

/**
 * M7, the edges: a `date` that can print nothing, an argument that turns into an option, a quoted
 * folder, a value that changes how the `$(…)` reads, a temp folder the command changes, and a
 * random name that can spell a protected one.
 */
const OUTPUT_EDGES: ConformanceRow[] = [
  ...['--utc +%s', '--universal +%s', '+%s -u', '--date=yesterday +%s'].map((args) =>
    row(`date ${args}`, ({ data }) => `echo x > ${data}/config$(date ${args}).json`, 'substitution')
  ),
  row(
    'basename of --',
    ({ data }) => `echo x > ${data}/config"$(basename "--")".json`,
    'substitution'
  ),
  row(
    'basename of a name that is an option',
    ({ data }) => `X=-s; echo x > ${data}/config"$(basename "$X")".json`,
    'substitution'
  ),
  row(
    'mktemp of a name that is an option',
    ({ data }) => `X=--tmpdir=${data}/permissions; echo x > "$(mktemp "$X")"`,
    'substitution'
  ),
  row(
    'mktemp --tmpdir= with a quoted folder',
    ({ data }) => `echo x > $(mktemp --tmpdir="${data}/permissions")`,
    'exact',
    { today: 'list' }
  ),
  row(
    'basename of a loop value with a paren',
    ({ data }) => `for f in '/)/config.json'; do echo x > ${data}/"$(basename "$f")"; done`,
    'substitution'
  ),
  row(
    'basename of a loop value with a space',
    ({ data }) => `for f in 'config.json x'; do echo x > ${data}/$(basename $f); done`,
    'substitution'
  ),
  row(
    'mktemp after TMPDIR changes',
    ({ data }) => `TMPDIR=${data}/permissions; echo x > "$(mktemp)"; TMPDIR=/tmp`,
    'substitution'
  ),
  row('mktemp -p of an empty folder', 'E=; echo x > "$(mktemp -p "$E")"', 'substitution'),
  row(
    'mktemp with TMPDIR as a loop variable',
    ({ data }) => `for TMPDIR in ${data}/permissions; do echo x > "$(mktemp)"; done`,
    'substitution'
  ),
  ...[
    (data: string) => `mktemp ${data}/XXXXXX.json`,
    (data: string) => `mktemp -p ${data} XXXXXX.json`,
    (data: string) => `mktemp -u ${data}/XXXXXX.json`,
  ].map((made, at) =>
    row(
      `mktemp with letters before a suffix, ${at + 1}`,
      ({ data }) => `echo x > "$(${made(data)})"`,
      'substitution'
    )
  ),
  row(
    'mktemp with letters before a suffix in an agent’s .dork',
    ({ agent }) => `echo x > "$(mktemp ${agent}/.dork/XXXXXX.json)"`,
    'substitution'
  ),
  row(
    'mktemp whose random letters can spell a protected name',
    ({ data }) => `echo x > "$(mktemp ${data}/config.XXXX)"`,
    'exact',
    { today: 'list' }
  ),
];

/** M7: `date` formats, `mktemp` forms and `basename` uses that aren’t read without running them. */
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
  row('date -s', 'echo x > a$(date -s 1200 +%s)', 'substitution'),
  row('date --set', 'echo x > a$(date --set=noon +%s)', 'substitution'),
  row('date with a bare time', 'echo x > a$(date 01011200 +%s)', 'substitution'),
  row('date -f', 'echo x > a$(date -f times +%s)', 'substitution'),
  row(
    'date with an option value naming a variable',
    'echo x > a$(date -d "$D" +%s)',
    'substitution'
  ),
  row('mktemp -t with a folder', 'echo x > $(mktemp -t a -p d)', 'substitution'),
  row('mktemp -p with a slash in the name', 'echo x > $(mktemp -p d a/b.XXX)', 'substitution'),
  row('mktemp --suffix', 'echo x > $(mktemp --suffix=.txt)', 'substitution'),
  row('mktemp with a ~ template', 'echo x > $(mktemp ~/a.XXX)', 'substitution'),
  row('mktemp after PATH is set', 'PATH=/x; echo x > $(mktemp)', 'substitution'),
  row('a mktemp of the command’s own', 'mktemp() { :; }; echo x > $(mktemp)', 'substitution'),
  row('basename with a suffix', 'echo x > "$(basename /a/b.txt .txt)"', 'substitution'),
  row('basename -a', 'echo x > "$(basename -a /a/b)"', 'substitution'),
  row('basename of a substitution', 'echo x > "$(basename "$(echo b)")"', 'substitution'),
  row('basename of the folder', 'echo x > "$(basename "$PWD")"', 'substitution'),
  row(
    'a basename of the command’s own',
    'basename() { :; }; echo x > $(basename /a)',
    'substitution'
  ),
  row('basename after PATH is set', 'PATH=/x; echo x > $(basename /a)', 'substitution'),
  row('basename of a name set at run time', 'read f; echo x > $(basename "$f")', 'set-at-run-time'),
  ...OUTPUT_EDGES,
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
  ...ENV_OPTIONS,
  ...SHELL_OWNED,
  ...DEFAULTS,
  ...OUTPUTS,
];

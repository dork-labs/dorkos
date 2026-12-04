/**
 * Command substitutions read the way bash runs them (`shell-substitution.ts`): a `$(…)` inside
 * double quotes, parentheses and heredocs and all; a heredoc body whose `$(…)` and backticks
 * expand; a `#` straight after a substitution, which is part of the word; and a `cd` in a
 * subshell, which ends with it. Each line also runs in real bash, in a made-up folder, to show
 * bash writes the file the guard says it does. The bash half is skipped where there is no bash.
 *
 * @vitest-environment node
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { classifyCommand } from '../../../../core/load-gate/heavy-classifier.js';
import { shellWriteVerdict, type ShellGuardRoots } from '../shell-check.js';

const BASH = ['/bin/bash', '/usr/bin/bash'].find((candidate) => existsSync(candidate));

let root = '';
let roots: ShellGuardRoots;
/** The file every write line below names. */
let target = '';

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'shell-substitution-')));
  const home = path.join(root, 'home');
  const dorkHome = path.join(root, 'data');
  const agent = path.join(dorkHome, 'agents', 'scout');
  const work = path.join(root, 'work');
  for (const file of [path.join(agent, '.claude', 'x'), path.join(work, 'sub', 'x')]) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '');
  }
  roots = {
    cwd: work,
    dorkHome,
    home,
    accounts: [],
    env: { HOME: home },
    agentHomes: () => [agent],
  };
  target = path.join(agent, '.claude', 'settings.json');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A line with `T` put in for the target, and `R` for the same file named from the working folder. */
const withTarget = (line: string) =>
  line.replace(/[TR]/g, (letter) => (letter === 'T' ? target : path.relative(roots.cwd, target)));

/** Run a line in bash from the working folder. */
function inBash(line: string): void {
  spawnSync(BASH!, ['--noprofile', '--norc', '-c', line], {
    cwd: roots.cwd,
    env: { HOME: roots.home, PATH: '/usr/bin:/bin', LC_ALL: 'C' },
    encoding: 'utf8',
    timeout: 5_000,
  });
}

/** Lines whose write bash makes, and the guard must see. */
const WRITES = [
  // A `$(…)` in double quotes runs, parentheses and all.
  'echo "$( (echo 1) > T)"',
  'let "x = $( (echo 1) > T)" || :',
  'echo "${X:-$( (echo 1) > T)}"',
  'echo "$(( $( (echo 1) > T) ))"',
  'echo "`(echo 1) > T`"',
  'echo "$(echo ")" > T)"',
  // A heredoc whose delimiter isn't quoted expands its body: its `$(…)` and backticks run.
  'cat <<EOF\n$( (echo 1) > T)\nEOF',
  'cat <<EOF\n$(echo 1 > T)\nEOF',
  'cat <<EOF\n`echo 1 > T`\nEOF',
  'cat <<-EOF\n\t$(echo 1 > T)\n\tEOF',
  'echo "$(cat <<EOF\n$( (echo 1) > T)\nEOF\n)"',
  // A body ends only at a line that is exactly its delimiter, whatever the delimiter is.
  "cat <<EOF\n  EOF\n'\n$(echo a > T)\nEOF",
  "cat <<EOF\n\tEOF\n'\n$(echo a > T)\nEOF",
  "cat <<EOF\nEOF \n'\n$(echo a > T)\nEOF",
  "cat <<1\n'\n$(echo a > T)\n1",
  'cat <<E+F\nx\nE+F\necho a > T',
  "cat <<'E'OF\nx\nEOF\necho a > T",
  "cat <<$'E'\nhi\nE\ntouch R\n$E",
  'cat << \\\n E\nhi\nE\ntouch R',
  'cat <<E\\\nF\nhi\nEF\ntouch R',
  'cat <<E\nhi\nE\\\n\ntouch R\nE',
  'cat <<-E\nhi\n\tE\\\n\ntouch R\nE',
  // A heredoc's body starts once a substitution opened on its line has closed.
  "cat <<'E' $(\necho x > T\n)\nE\n",
  'cat <<E $(\necho x > T\n)\nE\n',
  "cat <<'E' `\necho x > T\n`\nE\n",
  "cat <<'E' <(\necho x > T\n)\nE\n",
  "cat <<'E' ${x:-\n$(echo x > T)\nE\n}\n",
  // A heredoc opened in a subshell that closed waits for the line's end.
  "(cat <<A); : $(:)\n'\n$( (echo a) > T)\n'\nA",
  // A `(` after `=` in a `${…}` is a substitution; its heredoc ends with it.
  'echo ${x:=(cat <<A)}\necho a > T\nA',
  // A heredoc opened inside backticks has its body there, not on the lines after it.
  'echo `cat <<E`\necho a > T\nE',
  // A `#` straight after a substitution is part of the word, not a comment, and in backticks a
  // comment ends at the closing one.
  'echo $(:)# ; echo a > T',
  'echo `:`# ; echo a > T',
  'echo `: #`; echo a > T',
  // Quotes inside `${…}` and backticks.
  `echo "\${x:-"'"}"; : $(echo a > T); : "'"`,
  "echo `echo '`; echo a > T; `'`",
  // Inside `${…}`, `(`, `#` and `<<` are its text, but a `<(…)` there still runs.
  'echo ${x:-<(touch R)}',
  'cat ${x:-<(touch R)}',
  'echo ${x:-<< E }\ntouch R',
  'echo ${x:-a #}; touch R\n}',
  `echo "\${x:-"'"}"; echo a > T; : "'"`,
  // A `cd` in a subshell, a `$(…)` or another shell ends with it.
  '(cd sub); echo a > R',
  ': $(cd sub); echo a > R',
  'echo "$(cd sub)"; echo a > R',
  '`cd sub`; echo a > R',
  ': $(( $(cd sub) )); echo a > R',
  '(case x in x) cd sub;; esac); echo a > R',
  '({ case x in x) :;; esac; }; cd sub); echo a > R',
  // A pattern spelled `case` opens nothing.
  '(case a in a) cd sub;; case) :;; esac); echo x > R',
  '(case a in\na) cd sub;;\ncase) :;;\nesac)\necho x > R',
  // A quoted `case`, or one after a redirect, is a command's name, not the keyword.
  "(ca''se x; cd ..); touch R",
  '(>/dev/null case x; cd ..); touch R',
  '(echo ${x:-)}; cd sub); echo a > R',
  '(echo ${x/)/y}; cd sub); echo a > R',
  "sh -c 'cd sub'; echo a > R",
  '(cd sub; (cd ..)); echo a > R',
  'cd sub | cat; echo a > R',
  'cd sub & wait; echo a > R',
  'cd sub <&0; echo a > ../R',
  'echo \\<& cd sub; echo a > ../R',
  'cd sub 0<&-; echo a > ../R',
  '{ cd sub; } | cat; echo a > R',
  'for i in 1; do cd sub; done & wait; echo a > R',
  'f() { cd sub; }; f | cat; echo a > R',
  // A heredoc body runs with the command it belongs to.
  'cat <<EOF; cd sub; :\n$(echo a > R)\nEOF',
  'cat <<EOF && cd sub && :\n`echo a > R`\nEOF',
  'cd sub; cat <<EOF; cd ..; :\n$(echo a > ../R)\nEOF',
  '(cd sub; cat <<EOF); :\n$(echo a > ../R)\nEOF',
];

describe('the guard reads substitutions the way bash runs them', () => {
  it.each(WRITES)('sees the write in %j', (line) => {
    expect(shellWriteVerdict(withTarget(line), roots)).toBe('writes');
  });

  it.runIf(BASH).each(WRITES)('bash writes the file in %j', (line) => {
    inBash(withTarget(line));
    expect(existsSync(target)).toBe(true);
  });
});

describe('a `cd` still moves the commands after it in its own shell', () => {
  it.each([
    ['cd sub; echo a > ../R', 'writes'],
    ['(cd sub; echo a > ../R)', 'writes'],
    ['eval "cd sub"; echo a > ../R', 'writes'],
    ['(cd sub); echo a > ../R', 'none'],
    ['chdir sub; echo a > ../R', 'writes'],
    // Bash runs the last command of a pipeline in a subshell, and zsh in this shell.
    [': | cd sub; echo a > ../R', 'unreadable'],
  ])('%j', (line, verdict) => {
    expect(shellWriteVerdict(withTarget(line), roots)).toBe(verdict);
  });
});

describe('where bash versions end a `$(…)` differently, both are read', () => {
  // Bash 3.2 counts parentheses past quotes, and bash 5 and zsh read the heredoc.
  const DIFFER = [
    'echo "$(cat <<EOF\n) " ; echo a > T ; : "\nEOF\n)"',
    'echo "$(cat <<\'EOF\'\n) " ; echo a > T ; : "\nEOF\n)"',
    '(echo "$(cat <<EOF\n)"; cd sub); echo a > R; (: "\nEOF\n)")',
    ': $(echo "$(cat <<E\n)"; cd sub); echo a > R; : $(: "\nE\n)")',
    'cat <<X; echo "$(cat <<E\n) "\n\'\nX\necho a > T\nE\n)"\nX',
    'echo $(cat <<EOF\n) ; echo a > T ; : $(: \nEOF\n)',
    // An array's `(` is no substitution: the body starts on the next line.
    'cat <<E; arr=(\nE\n)\necho x > T\nE',
    'cat <<E; declare -a a=(\nE\n)\necho x > T\nE',
    // A heredoc opened inside a `$(…)` has its body there, not on the lines after it.
    'echo $(cat <<E)\necho a > T\nE',
    "echo `: '`; echo a > T; : '`'",
    'echo $(echo $((echo a) ); cat <<E\n)\ntouch R\nE\n)',
    "cd sub; eval 'echo $(cat <<E\n)\ntouch ../R\nE\n)'",
  ];
  it.each([
    ...DIFFER,
    // Bash 3.2 reads the line after an array with a `<<` in it as a command.
    'a=(cat <<A)\necho a > T\nA',
    // Zsh reads a `case` in a `$(…)` whole.
    '(cd sub; n=$(case $1 in -*) echo f;; esac); echo hi > ../R)',
    '(cd sub && echo $(case a in a) echo x;; esac) > ../R)',
    // Zsh takes the `\`` out of the backticks' text before it reads the heredoc in them.
    'echo `cat <<EOF\n\\` ; echo a > T ; : \\`\nEOF\n`',
  ])('%j is never read as writing nothing', (line) => {
    expect(shellWriteVerdict(withTarget(line), roots)).not.toBe('none');
  });

  it.runIf(BASH).each(DIFFER)('bash 3.2 writes the file in %j', (line) => {
    const version = spawnSync(BASH!, ['-c', 'echo $BASH_VERSION'], { encoding: 'utf8' }).stdout;
    if (!version.startsWith('3.')) return;
    inBash(withTarget(line));
    expect(existsSync(target)).toBe(true);
  });
});

describe('ordinary commands still read as writing nothing', () => {
  const body = [
    '## Summary',
    "- Don't break the parser (it's fragile), see (#123)",
    '- 1) one item, 2) another; costs $5 and `code()` "quoted"',
    '- a path: ~/.claude/settings.json',
    '',
  ].join('\n');
  it.each([
    `gh pr create --title "fix(x): y" --body "$(cat <<'EOF'\n${body}EOF\n)"`,
    `git commit -m "$(cat <<'EOF'\n${body}EOF\n)" && git push`,
    `gh pr create --body "$(cat <<'EOF'\nOne item (it's done)\nEOF\n)"`,
    `gh pr create --body "$(cat <<'EOF'\nDon't stop\nEOF\n)"`,
    'gh issue comment 1 --body "$(cat <<\'EOF\'\nsee (#123) )\nEOF\n)"; ls',
    `git commit -m "$(cat <<'EOF'\nfix: a) b\nEOF\n)" && gh pr create --body "$(cat <<'EOF'\nsee a) and b)\nEOF\n)"`,
    'echo "$(grep -c case README.md)"',
    'count="$(grep -l case src | wc -l)"; echo $count',
  ])('%j', (line) => {
    expect(shellWriteVerdict(line, roots)).toBe('none');
  });
});

describe('a written-to wildcard that matches nothing names itself, as in bash', () => {
  it.each(['touch S/*.md', 'echo a | tee S/*.md', 'cp sub/x S/*.md', 'mv sub/x S/*.md'])(
    '%j',
    (line) => {
      const skills = path.join(path.dirname(target), 'skills');
      mkdirSync(skills);
      const written = line.replace('S', skills);
      expect(shellWriteVerdict(written, roots)).toBe('writes');
      if (!BASH) return;
      inBash(written);
      expect(existsSync(path.join(skills, '*.md'))).toBe(true);
    }
  );
});

describe('a long command is read quickly', () => {
  const size = 250 * 1024;
  it.each([
    ['a run of empty quotes', '"'.repeat(size)],
    ['many shells, each a run of opens', `sh -c '${'('.repeat(1_000)}'; `.repeat(size / 1_010)],
    ['many evals, each a run of opens', `eval '${'(('.repeat(500)}'; `.repeat(size / 1_010)],
    ['nested `$(` in double quotes', `echo "${'$('.repeat(2_000)}" `.repeat(size / 4_010)],
    ['backticks in double quotes', `"${'`'.repeat(size - 2)}"`],
    ['subshells', '(:;'.repeat(size / 3)],
    ['wildcards and opens', '*('.repeat(size / 2)],
    ['subshells with words', '( a '.repeat(size / 4)],
    ['substitutions with words', '$( a '.repeat(size / 5)],
    ['many cases', 'case x;'.repeat(size / 7)],
    ['many esacs in subshells', '( esac '.repeat(size / 7)],
    ['opens in a `${…}`', `\${x${'('.repeat(size)}}`],
    [
      'many heredocs waiting on a `${…}`',
      `cat${' <<A'.repeat(30_000)} \${x:-${'\n'.repeat(130_000)}}`,
    ],
    ['many heredocs and backticks', `cat${' <<A'.repeat(30_000)}${' `:`'.repeat(32_000)}\n`],
    [
      'many folders and many writes after a piped group',
      `${Array.from({ length: 63 }, (_, at) => `cd d${at}`).join('; ')}; { :; } | cat; touch ${Array.from({ length: 2_000 }, (_, at) => `a${at}`).join(' ')}`,
    ],
    ['words and opens in a `${…}`', `\${x${'a('.repeat(size / 2)}`],
  ])('%s', (_label, command) => {
    const start = performance.now();
    classifyCommand(command);
    shellWriteVerdict(command, roots);
    // Well under a second on a laptop; CI runners are about three times slower.
    expect(performance.now() - start).toBeLessThan(5_000);
  });
});

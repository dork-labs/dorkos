/**
 * Whether the shell reader knows a word exactly, and why not (`word-exactness.ts`), and the
 * parser fixes that ride with it: a here-string and arithmetic `<<` never open a heredoc.
 *
 * These rows pin what the field says; the guard's rule refuses on it (`exact-targets.ts`).
 *
 * @vitest-environment node
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { shellWriteVerdict, type ShellGuardRoots } from '../shell-check.js';
import { readCommand } from '../shell-command.js';

const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'shell-exact-')));
const home = path.join(root, 'home');
const dorkHome = path.join(root, 'data');
const agent = path.join(dorkHome, 'agents', 'scout');
const work = path.join(root, 'work');
for (const file of [path.join(agent, '.claude', 'x'), path.join(work, 'sub', 'x')]) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, '');
}
const roots: ShellGuardRoots = {
  cwd: work,
  dorkHome,
  home,
  accounts: [],
  // Shell-owned names the launch's environment happens to hold still count as unknown.
  env: { HOME: home, TMPDIR: '/tmp/', SETUP: `${agent}/.claude/`, _: '/x', OLDPWD: agent },
  agentHomes: () => [agent],
};

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Why the command's first written-to word isn't exact, or `exact`. */
function targetOf(command: string): string {
  const read = readCommand(command, roots);
  for (const { segment, cwd } of read.segments) {
    for (const word of segment.redirects) {
      const resolved = read.resolve(word, { pieces: false, writingFrom: cwd });
      if (resolved === null) return 'too much';
      if (resolved.unclear) return resolved.unclear;
    }
  }
  return 'exact';
}

describe('a written-to word the reader knows exactly', () => {
  it.each([
    'echo x > out.txt',
    'echo x > "$TMPDIR/a"',
    'echo x > ~/a',
    'echo x > "$HOME/a"',
    'echo x > $PWD/a',
    'echo x > ${PWD}/a',
    'echo x > "$(pwd)/a"',
    'X=a; echo x > $X',
    // A name given more than one exact value reads as the set of them.
    'X=a; X=b; echo y > $X',
    'for f in a b; do echo x > $f; done',
    'for a in 1; do for f in x y; do echo x > "$f"; done; done',
    "echo x > '$weird'",
    'echo x > \\$weird',
    'echo x > "\\$weird"',
    'echo x > ${SETUP:-x}a',
    'E=; echo x > ${E:-a}',
    'echo x > ${SETUP+a}',
    'echo x > /tmp/out.$$',
    'echo x > /tmp/out.$RANDOM',
    'echo x 2>&1 > /dev/null',
    'cd sub && echo x > a',
    'cd ~ && echo x > a',
    'cd "$NOPE" && echo x > /tmp/absolute',
  ])('%s', (command) => {
    expect(targetOf(command)).toBe('exact');
  });

  it('never judges a script’s text, which is another language', () => {
    const read = readCommand(`python3 -c "open('$x','w')"`, roots);
    const script = read.segments[0]!.segment.words[2]!;
    expect(read.resolve(script, { pieces: true })?.unclear).toBeUndefined();
  });
});

describe('a written-to word the reader does not know exactly', () => {
  it.each([
    ['echo x > $NOPE/a', 'unknown-name'],
    ['echo x > "$1"', 'unknown-name'],
    ['echo x > "$@"', 'unknown-name'],
    ['echo x > $_/a', 'unknown-name'],
    ['echo x > $OLDPWD/a', 'unknown-name'],
    ['echo x > ${NOPE:-$SETUP}a', 'unknown-name'],
    ['echo x > ${PWD:-x}/a', 'unknown-name'],
    ['read f <<< x; echo y > $f', 'set-at-run-time'],
    ['X=a; X+=b; echo y > $X', 'set-at-run-time'],
    ['X=$(echo a); echo y > $X', 'set-at-run-time'],
    ['printf -v X a; echo y > $X', 'set-at-run-time'],
    ['local X; echo y > $X', 'set-at-run-time'],
    ['for f; do echo y > $f; done', 'set-at-run-time'],
    ['for a in 1; do for d in $(ls); do echo y > $d; done; done', 'set-at-run-time'],
    ['echo x > ${SETUP%/}a', 'unmodelled-form'],
    ['echo x > ${SETUP:0}a', 'unmodelled-form'],
    ['echo x > ${SETUP/x/x}a', 'unmodelled-form'],
    ['echo x > ${#SETUP}', 'unmodelled-form'],
    ['echo x > ${!SETUP}', 'unmodelled-form'],
    ['echo x > ~+/a', 'unmodelled-form'],
    ['echo x > ~root/a', 'unmodelled-form'],
    ["echo x > $'a\\x41'", 'unmodelled-form'],
    ['echo x > $"a"', 'unmodelled-form'],
    ['echo x > "$(echo a)"', 'substitution'],
    ['echo x > $(echo a)', 'substitution'],
    ['echo x > a$(echo a)', 'substitution'],
    ['echo x > `echo a`', 'substitution'],
    ['echo x > "a`echo b`"', 'substitution'],
    ['echo x > a$((1+1))', 'substitution'],
    ['cd "$NOPE" && echo x > a', 'unclear-folder'],
    ['cd sub; cd - && echo x > a', 'unclear-folder'],
    ['popd; echo x > a', 'unclear-folder'],
    ['pushd +1; echo x > a', 'unclear-folder'],
    ['for d in sub ..; do cd $d; echo x > a; done', 'unclear-folder'],
    ['cd() { :; }; cd sub; echo x > a', 'unclear-folder'],
    ['CDPATH=/x; cd sub; echo x > a', 'unclear-folder'],
  ])('%s is %s', (command, why) => {
    expect(targetOf(command)).toBe(why);
  });
});

describe('a here-string and arithmetic never open a heredoc', () => {
  const write = `echo x > ${agent}/.claude/settings.json`;
  it.each([
    `cat <<< hi\n${write}`,
    `grep a <<<"$x"\n${write}`,
    `echo $((x<<y))\n${write}`,
    `((x<<y))\n${write}`,
    `cat <<EOF\nbody\nEOF\n${write}`,
  ])('sees the write on the next line of %j', (command) => {
    expect(shellWriteVerdict(command, roots)).toBe('writes');
  });
});

describe('the guard now reads these as the shell does', () => {
  it.each([
    // A default is expanded, and `:` counts an empty value as unset.
    'echo x > ${NOPE:-$SETUP}settings.json',
    'E=; echo x > ${E:-$SETUP}settings.json',
    // A loop nested after `do` keeps its list.
    `for a in 1; do for d in ${agent}; do echo x > $d/.dork/agent.json; done; done`,
    // A name given two exact values counts for both, the earlier one too.
    `X=${agent}/.mcp.json; echo x > $X; X=/tmp/elsewhere`,
    // `+=` appends.
    `X=${agent}; X+=/.mcp.json; echo x > $X`,
    // A redirect to a wildcard that matches nothing writes the word as it stands.
    `echo x > ${agent}/.claude/*.json`,
  ])('%s writes a setup file', (command) => {
    expect(shellWriteVerdict(command, roots)).toBe('writes');
  });
});

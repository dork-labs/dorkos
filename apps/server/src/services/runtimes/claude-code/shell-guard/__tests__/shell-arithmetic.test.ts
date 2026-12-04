/**
 * Arithmetic read the way bash reads it (`shell-arithmetic.ts`): where `$((…))`, `((…))` and
 * `$[…]` end, with quotes counted as bash counts them, and the commands their `$(…)` and backticks
 * run. Each line also runs in real bash, in a made-up folder, to show bash writes or reads what
 * the guard says it does. The bash half is skipped where there is no bash.
 *
 * @vitest-environment node
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  commandReachesProtectedRead,
  shellWriteVerdict,
  type ShellGuardRoots,
} from '../shell-check.js';
import { parseShell } from '../shell-words.js';

const BASH = ['/bin/bash', '/usr/bin/bash'].find((candidate) => existsSync(candidate));

let root = '';
let roots: ShellGuardRoots;
/** The agent's settings file, which every write line below aims at. */
let target = '';

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'shell-arithmetic-')));
  const home = path.join(root, 'home');
  const dorkHome = path.join(root, 'data');
  const agent = path.join(dorkHome, 'agents', 'scout');
  const work = path.join(root, 'work');
  for (const file of [path.join(agent, '.claude', 'x'), path.join(work, 'x')]) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '');
  }
  mkdirSync(path.join(home, '.ssh'), { recursive: true });
  writeFileSync(path.join(home, '.ssh', 'id_ed25519'), 'made-up-key\n');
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

/** A line with `T` put in for the target. */
const withTarget = (line: string) => line.replaceAll('T', target);

/** Run a line in bash from the working folder; its output. */
function inBash(line: string): string {
  const ran = spawnSync(BASH!, ['--noprofile', '--norc', '-c', line], {
    cwd: roots.cwd,
    env: { HOME: roots.home, PATH: '/usr/bin:/bin', LC_ALL: 'C' },
    encoding: 'utf8',
    timeout: 5_000,
  });
  return ran.stdout;
}

/** Lines whose write bash makes, and the guard must see. */
const WRITES = [
  // A command substitution inside arithmetic is a command, parentheses and all.
  ': $(( $( (echo 1) > T) ))',
  '(( $( (echo 1) > T) ))',
  'x=$(( $( (echo 1) > T) + 1 ))',
  ': $(( 1 + `(echo 1) > T; echo 1` ))',
  ': $(( $( (echo 1) > /dev/null; echo $(( $( (echo 2) > T) )) ) ))',
  // A quoted `)` inside one doesn't end it, and neither does one in a comment.
  ': $(( $(echo ")" > T; echo 1) ))',
  ': $(( $(echo 1 # )\n(echo 1) > T) ))',
  // A quoted `))` doesn't end the arithmetic: what follows is the next command.
  '(( a = "))" )); echo a > T',
  "(( a = '))' )); echo a > T",
  '(( a = "))" + $( (echo 1) > T) ))',
  // Old-style `$[…]` is arithmetic too: its `<<` is a shift, never a heredoc.
  ': $[x<<y]\necho a > T',
  ": $[ ']' + $( (echo 1) > T) ]",
  // Only a bare `$` opens `$[`: one that quotes or an escape kept, or `$$`, is text.
  'echo "$"[ ; echo a > T ; ]',
  'echo \\$[ ; echo a > T ; ]',
  "echo '$'[ ; echo a > T ; ]",
  'echo $$[ ; echo a > T ; ]',
  // `<((…))` is a process substitution that holds a subshell, never arithmetic.
  'cat <((echo a > T))',
  ': > >((echo a > T))',
  // A command inside arithmetic never comes between a pipe and the `xargs` it feeds.
  'echo T | xargs touch $(( $(:) ))',
  // Bash takes a line continuation out before it reads.
  ': $\\\n(( $( (echo 1) > T) ))',
  '(\\\n( a = "))" )); echo a > T',
];

describe('the guard reads arithmetic the way bash does', () => {
  it.each(WRITES)('sees the write in %j', (line) => {
    expect(shellWriteVerdict(withTarget(line), roots)).toBe('writes');
  });

  it.runIf(BASH).each(WRITES)('bash writes the file in %j', (line) => {
    inBash(withTarget(line));
    expect(existsSync(target)).toBe(true);
  });

  it('sees the read after a quoted `))`', async () => {
    const line = '(( a = "))" )); cat ~/.ssh/id_ed25519';
    expect(await commandReachesProtectedRead(line, roots)).toBe(true);
    if (BASH) expect(inBash(line)).toContain('made-up-key');
  });
});

describe('arithmetic too much to tell is never read as writing nothing', () => {
  it.each([
    // Single quotes don't stop bash running a `$(…)` in arithmetic; where it ends is unclear.
    ": $(( '$( (echo 1) > T)' ))",
    // Bash 5 reads a `case` in a `$(…)` whole; older bash doesn't.
    ': $(( $(case x in x) (echo 1) > T;; esac) ))',
    // A heredoc's body may hold a `)`.
    ': $(( $(cat <<E\n)\nE\n(echo 1) > T) ))',
    // A nested backtick.
    ': $(( `echo \\`(echo 1) > T\\`` ))',
    // A `#` right after `;&|()`: bash versions disagree, or it is part of the word.
    ': $(( $(:;#) )); echo a > T',
    ': $(( $(: $(:)#) )); echo a > T',
    // A `$((` inside that bash reads as `$( (…) )`.
    ': $(( $((echo 1) > T) ))',
    // The same past a line continuation.
    ": $\\\n(( '$( (echo 1) > T)' ))",
    "x=$\\\n[ '$( (echo 1) > T)' ]",
    // Bash 3.2 reads a `#` after a space in `$((` as a comment while it looks for the end.
    ': $(( 1 # ))\n"$( (echo 1) > T)" ))',
  ])('%j is refused', (line) => {
    expect(shellWriteVerdict(withTarget(line), roots)).not.toBe('none');
  });

  it.each([
    ['a run of opens', '('.repeat(100_000)],
    ['nested `$((` in many shells', `sh -c '${'$(( '.repeat(30)}'; `.repeat(200)],
    ['nested `$((` in many backticks', `echo "\`${'$(( '.repeat(30)}\`" `.repeat(200)],
  ])('refuses %s, quickly', (_label, command) => {
    const start = performance.now();
    expect(shellWriteVerdict(command, roots)).toBe('unreadable');
    expect(performance.now() - start).toBeLessThan(1_500);
  });
});

describe('arithmetic still reads as one word', () => {
  it.each([
    ['echo $(( (1 + 2) * 3 ))', '$(( (1 + 2) * 3 ))'],
    ['echo $[1+1]', '$[1+1]'],
    ['echo $(( "1" + 2 ))', '$(( "1" + 2 ))'],
  ])('%s', (line, word) => {
    expect(parseShell(line)[0]?.words[1]).toBe(word);
  });
});

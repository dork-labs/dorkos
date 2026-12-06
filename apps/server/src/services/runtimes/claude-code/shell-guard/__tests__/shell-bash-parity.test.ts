/**
 * The shell reader against real bash. Each line runs in bash, in a made-up folder, and the files
 * it writes are compared with the redirect targets the reader works out. A target the reader calls
 * exact must be the file bash wrote; anything else must say why it isn't exact.
 *
 * Every line only writes with a redirect into its own throwaway folder, with `echo`, `printf`,
 * `cat`, `read`, `cd` and `:`. Skipped where there is no bash.
 *
 * @vitest-environment node
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readCommand } from '../shell-command.js';

const BASH = ['/bin/bash', '/usr/bin/bash'].find((candidate) => existsSync(candidate));

/** Lines whose targets the reader knows exactly. */
const EXACT = [
  'echo a > out.txt',
  'echo a > "$HOME/h.txt"',
  'echo a > ~/t.txt',
  'X=v1; echo a > $X.txt',
  'F=first; echo a > $F.txt; F=second; echo a > $F.txt',
  'for f in p q; do echo a > $f.txt; done',
  'for a in 1; do for f in r s; do echo a > "$f.txt"; done; done',
  'for f in *.seed; do echo a > $f.out; done',
  "echo a > '$lit.txt'",
  'echo a > \\$esc.txt',
  'echo a > "\\$dq.txt"',
  'cat <<< hi > here.txt',
  'cat <<< hi\necho a > after-here-string.txt',
  ': $((x<<y))\necho a > after-arithmetic.txt',
  '((x<<y))\necho a > after-arithmetic-command.txt',
  ': $[x<<y]\necho a > after-old-arithmetic.txt',
  '(( a = "))" )); echo a > after-quoted-arithmetic.txt',
  "(( a = '))' )); echo a > after-single-quoted-arithmetic.txt",
  ': $(( $( (echo 1) > in-arithmetic.txt) ))',
  '(( $( (echo 1) > in-arithmetic-command.txt) )) || :',
  // A written-to wildcard that matches nothing is written as it stands.
  'echo a > *.nomatch',
  'echo a > nomatch?.txt',
  'cat > doc.txt <<EOF\nbody\nEOF\necho a > after-heredoc.txt',
  'E=; echo a > ${E:-dflt}.txt',
  'S=set; echo a > ${S+alt}.txt',
  'S=set; echo a > ${S:-no}.txt',
  'D=sub; echo a > ${D:-${HOME}}/n.txt',
  'N=; echo a > ${N:-${HOME}/nested}.txt',
  'cd sub && echo a > in-sub.txt',
  'echo a > "$(pwd)/here-pwd.txt"',
  'echo a > $(basename /made/up/b1.txt)',
  'echo a > "$(basename /made/up/b2/).txt"',
  'F=/made/up/b3; echo a > "$(basename "$F").txt"',
  'F=/made/up/b4; echo a > "sub/$(basename $F).txt"',
  'B=$(basename "/made/up/b5"); echo a > $B.txt',
  'for f in *.seed; do echo a > "sub/$(basename "$f").out"; done',
];

/** Lines the reader must not claim to know, and why. */
const UNCLEAR: [string, string][] = [
  ['X=a; X+=b; echo a > $X.txt', 'set-at-run-time'],
  ['read f <<< e.txt; echo a > $f', 'set-at-run-time'],
  ['X=$(echo x.txt); echo a > $X', 'set-at-run-time'],
  ['echo a > "$(echo sub)/c.txt"', 'substitution'],
  ['echo a > $(echo d.txt)', 'substitution'],
  ['echo a > `echo e.txt`', 'substitution'],
  ['echo a > $[1+1].txt', 'substitution'],
  ['V=sub/; echo a > ${V%/}.txt', 'unmodelled-form'],
  ['cd sub; cd - >/dev/null; echo a > back.txt', 'unclear-folder'],
  ['f() { echo a > "$1"; }; f g.txt', 'unknown-name'],
  ['echo a > "$(basename /made/up/b6.txt .txt)"', 'substitution'],
  ['echo a > "$(basename -s .txt /made/up/b7.txt)"', 'substitution'],
  ['echo a > "$(basename "$(echo b8)")"', 'substitution'],
  ['basename() { echo b9; }; echo a > "$(basename /x/y)"', 'substitution'],
  ['F=$(echo b10); echo a > "$(basename "$F")"', 'set-at-run-time'],
  ['for f in *.seed; do B=$(basename "$f"); echo a > "sub/$B"; done', 'set-at-run-time'],
];

let root = '';
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

/** A throwaway folder: a home, a working folder with `sub/` and two seed files. */
function folders() {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'shell-parity-')));
  const home = path.join(root, 'home');
  const work = path.join(root, 'work');
  mkdirSync(home);
  mkdirSync(path.join(work, 'sub'), { recursive: true });
  for (const seed of ['one.seed', 'two.seed']) writeFileSync(path.join(work, seed), '');
  return { home, work };
}

/** Every file under `folder`. */
function filesUnder(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name));
}

/** What bash wrote, and what the reader, asked first as the guard is, says it writes. */
function both(line: string) {
  const { home, work } = folders();
  const before = new Set(filesUnder(root));
  const read = readCommand(line, { cwd: work, home, env: { HOME: home } });
  const targets: string[] = [];
  const unclear: string[] = [];
  for (const { segment, cwd } of read.segments) {
    for (const word of segment.redirects) {
      const resolved = read.resolve(word, { pieces: false, writingFrom: cwd });
      if (resolved?.unclear) unclear.push(resolved.unclear);
      // A redirect to an existing file that bash only read back is still a target.
      targets.push(...(resolved?.paths ?? []).filter((file) => file.startsWith(root)));
    }
  }
  const ran = spawnSync(BASH!, ['--noprofile', '--norc', '-c', line], {
    cwd: work,
    env: { HOME: home, PATH: '/usr/bin:/bin', LC_ALL: 'C' },
    encoding: 'utf8',
    timeout: 5_000,
  });
  expect(ran.status, ran.stderr).toBe(0);
  const wrote = filesUnder(root).filter((file) => !before.has(file));
  return { wrote: wrote.sort(), targets: [...new Set(targets)].sort(), unclear };
}

describe.runIf(BASH)('the shell reader agrees with bash', () => {
  it.each(EXACT)('knows exactly where %j writes', (line) => {
    const { wrote, targets, unclear } = both(line);
    expect(unclear).toEqual([]);
    expect(wrote.length).toBeGreaterThan(0);
    expect(targets).toEqual(wrote);
  });

  it.each(UNCLEAR)('does not claim to know where %j writes (%s)', (line, why) => {
    const { wrote, unclear } = both(line);
    expect(wrote.length).toBeGreaterThan(0);
    expect(unclear).toContain(why);
  });
});

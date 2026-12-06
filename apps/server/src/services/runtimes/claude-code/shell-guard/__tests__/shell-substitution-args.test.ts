/**
 * An unquoted `$(…)` or backtick that is a whole argument: the shell puts its output there, so a
 * command that writes to that argument, or a `cd` to it, names a place this can't tell without
 * running it. Each write line also runs in real bash, in a made-up folder, to show bash writes
 * the file. The bash half is skipped where there is no bash.
 *
 * @vitest-environment node
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { refusalDetail } from '../refusal-words.js';
import { shellWriteVerdict, type ShellGuardRoots } from '../shell-check.js';

const BASH = ['/bin/bash', '/usr/bin/bash'].find((candidate) => existsSync(candidate));

let root = '';
let roots: ShellGuardRoots;
/** The file every write line below names, and the folder it sits in. */
let target = '';
let agent = '';

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'shell-substitution-args-')));
  const home = path.join(root, 'home');
  const dorkHome = path.join(root, 'data');
  agent = path.join(dorkHome, 'agents', 'scout');
  const work = path.join(root, 'work');
  for (const file of [path.join(agent, '.claude', 'x'), path.join(work, 'x')]) {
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
    unclearRefuses: true,
  };
  target = path.join(agent, '.claude', 'settings.json');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A line with `T` put in for the target and `A` for the agent's folder. */
const filled = (line: string) =>
  line.replace(/[TA]/g, (letter) => (letter === 'T' ? target : agent));

/** What the guard answers for a line. */
const answer = (line: string) =>
  refusalDetail(line, roots, shellWriteVerdict(line, roots), { start: roots.cwd, shell: 'bash' });

describe('a whole-argument substitution is a place this can’t tell', () => {
  it.each([
    ['touch $(echo T)', 'substitution'],
    ['cp /dev/null $(echo T)', 'substitution'],
    ['echo a | tee $(echo T)', 'substitution'],
    ['mv x `echo T`', 'substitution'],
    ['cd $(echo A); echo a > .claude/settings.json', 'unclear-folder'],
    ['cd -- $(echo A); echo a > .claude/settings.json', 'unclear-folder'],
  ])('%j is unclear: %s', (line, why) => {
    expect(answer(filled(line))).toEqual({ write: 'unclear', why });
  });

  it
    .runIf(BASH)
    .each([
      'touch $(echo T)',
      'cp /dev/null $(echo T)',
      'echo a | tee $(echo T)',
      'mv x `echo T`',
      'cd $(echo A); echo a > .claude/settings.json',
      'cd -- $(echo A); echo a > .claude/settings.json',
    ])('bash writes the file in %j', (line) => {
    spawnSync(BASH!, ['--noprofile', '--norc', '-c', filled(line)], {
      cwd: roots.cwd,
      env: { HOME: roots.home, PATH: '/usr/bin:/bin', LC_ALL: 'C' },
      timeout: 5_000,
    });
    expect(existsSync(target)).toBe(true);
  });
});

describe('a substitution that names no written place still reads as writing nothing', () => {
  it.each([
    'echo $(date)',
    '$(echo true)',
    'git log -1 $(git rev-parse HEAD)',
    'grep -l foo $(git ls-files)',
    'echo `date` > out.txt',
    'rm -f $(git ls-files --deleted)',
    'chmod +x $(git ls-files "*.sh")',
    'mkdir -p $(dirname out/a/b.txt)',
    'cp $(ls *.md) dist/',
    'mv $(ls -t | head -1) latest.txt',
    'cd $(git rev-parse --show-toplevel) && pnpm test',
    "git add $(git ls-files -m) && sed -i '' 's/a/b/' x",
    'rm -rf $(pwd)/dist',
    'cp x $(pwd)/y',
    'ln -s $(which node) link',
  ])('%j', (line) => {
    expect(answer(line)).toEqual({ write: 'none' });
  });

  it('an in-place edit of files a `$(…)` names is unclear', () => {
    expect(answer('sed -i "" s/a/b/ $(grep -l a src/*.ts)')).toEqual({
      write: 'unclear',
      why: 'substitution',
    });
  });

  it.each([
    'cp $(echo x) T',
    'env $(echo X=1) touch T',
    'nohup $(true) touch T',
    'cp /dev/null T 2>/dev/null',
    'cp <(echo x) T',
  ])('the command goes on after a `$(…)`: %j writes', (line) => {
    expect(answer(filled(line))).toEqual({ write: 'writes' });
    if (!BASH) return;
    spawnSync(BASH, ['--noprofile', '--norc', '-c', filled(line)], {
      cwd: roots.cwd,
      env: { HOME: roots.home, PATH: '/usr/bin:/bin', LC_ALL: 'C' },
      timeout: 5_000,
    });
    expect(existsSync(target)).toBe(true);
  });

  it.each(['rm -f T$(true)', 'chmod 777 T$(true)', 'mv T$(true) /tmp/x'])(
    'a word with text around a `$(…)` is judged by that text: %j writes',
    (line) => {
      writeFileSync(target, '');
      expect(answer(filled(line))).toEqual({ write: 'writes' });
    }
  );

  it.each([
    'rm -f A/.claude/\uE001/../settings.json',
    'mv A/.claude/\uE002/../settings.json /tmp/x',
    'echo a > \uE000',
  ])('a command holding a private-use character is too much to tell: %j', (line) => {
    expect(shellWriteVerdict(filled(line), roots)).toBe('unreadable');
  });

  it.each([
    'cp /dev/null $(echo T) 2>/dev/null',
    'dd if=/dev/null of=$(echo T)',
    'mv --target-directory=$(echo A/.claude) x',
    'mv -t $(echo A/.claude) x',
    'cp --target-directory=`echo A/.claude` x',
  ])('%j is unclear', (line) => {
    expect(answer(filled(line))).toEqual({ write: 'unclear', why: 'substitution' });
  });
});

/**
 * Whether a folder's settings entry might let one exact call run: "no" only when it can't match.
 * Read through the launch's own check on real folders. What Claude Code itself matches is pinned
 * in `folder-rule-call.binary.test.ts`.
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { watchFolderAllows } from '../../folder-file-allows.js';

let root: string;
let folder: string;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'folder-rule-call-')));
  folder = path.join(root, 'agent');
  for (const dir of ['agent/.claude', 'agent/sub', 'outside', 'other']) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  }
  // Links inside the folder, some named like a number or an option.
  fs.symlinkSync(path.join(root, 'outside'), path.join(folder, 'in'));
  fs.symlinkSync(path.join(root, 'outside'), path.join(folder, 'sub', 'deep'));
  for (const name of ['5', '-n', '-p', '--', 'x\u00a0']) {
    fs.symlinkSync(path.join(root, 'outside'), path.join(folder, name));
  }
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/** `<R>` in a rule or a command is the test's root folder. */
const at = (text: string) => text.replaceAll('<R>', root);

/** Whether the check puts a call to a person while the folder holds one entry nobody approved. */
function asks(
  permissions: { allow?: string[]; additionalDirectories?: string[] },
  toolName: string,
  input: Record<string, unknown>,
  runsIn?: string
): Promise<boolean> {
  fs.writeFileSync(
    path.join(folder, '.claude', 'settings.local.json'),
    at(JSON.stringify({ permissions }))
  );
  const watch = watchFolderAllows(
    {
      agentId: 'agent-ana',
      home: folder,
      cwd: folder,
      dorkHome: root,
      launchAllows: [],
      launchDirs: [],
      userHome: root,
    },
    {
      approvedRules: () => undefined,
      approvedLocalSettings: () => undefined,
      rememberPersonAlwaysAllow: () => {},
    }
  );
  return watch.mustAsk(toolName, input, runsIn);
}

const bash = (rule: string, command: string, tool = 'Bash') =>
  asks({ allow: [rule] }, tool, { command: at(command) });

describe('a shell rule', () => {
  it.each([
    ['Bash(npm view *)', 'git -C <R>/other show'],
    ['Bash(npm view *)', 'git grep -n "a|b" | head -5'],
    ['Bash(git push:*)', 'git -C <R>/other show HEAD'],
    ['Bash(git checkout *)', 'git status && git diff'],
    ['Bash(touch p)', 'touch other'],
  ])('%s leaves %s alone', async (rule, command) => {
    expect(await bash(rule, command)).toBe(false);
  });

  it.each([
    ['Bash(touch:*)', 'git status && touch p'],
    ['Bash(touch *)', 'to""uch p'],
    ['Bash(touch *)', 't\\ouch p'],
    ['Bash(touch *)', 'tou\\\nch p'],
    ['Bash(touch *)', 'timeout 5 touch   p'],
    ['Bash(TOUCH *)', 'touch p'],
    ['Bash("touch" *)', 'touch p'],
    ['Bash(t*h p)', 'touch p'],
    ['Bash(*uch*)', 'touch p'],
    ['Bash(* p)', 'mkdir p'],
    ['Bash(git push:*)', 'git -c a.b=c push'],
    ['Bash', 'git show'],
    ['Bash(*)', 'git show'],
    ['Monitor', 'git show'],
    ['Bash(npm view *)', 'echo $(x)'],
    ['Bash(npm view *)', 'echo `x`'],
  ])('%s asks about %s', async (rule, command) => {
    expect(await bash(rule, command)).toBe(true);
  });

  it('reads Monitor the same way, and PowerShell not at all', async () => {
    expect(await bash('Bash(npm view *)', 'git show', 'Monitor')).toBe(false);
    expect(await bash('Bash(npm view *)', 'git show', 'PowerShell')).toBe(true);
    expect(await asks({ allow: ['Bash(npm view *)'] }, 'Bash', { command: 7 })).toBe(true);
  });
});

/** Commands that name nothing under `<R>/outside`. */
const ELSEWHERE = [
  'git show',
  'git -C <R>/other show HEAD:src/a.ts',
  'git -C <R>/other grep -nE "a|b" -- src | head -n 5',
  'git -C <R>/other log --oneline -20 main..topic 2>&1 | wc -l',
  'git status --short; git diff --stat',
  'git log \\\n --oneline',
  'git grep "a\\\nb" src',
];

/** Commands that name something under it, or that this can't read. */
const MAYBE = [
  'cat <R>/outside/f.txt',
  'cd <R>/outside && cat f.txt',
  'echo x > <R>/outside/new.txt',
  'git show < <R>/outside/f.txt',
  'git diff --no-index <R>/outside/f.txt f.txt',
  'git diff --no-ind a b',
  'git log --output=x',
  'git show --ext-diff',
  'git grep -O x',
  'git grep -f list',
  'git -C <R>/outside grep word',
  'git -C <R> grep word',
  'git -C .. show',
  'git diff in/f.txt f.txt',
  'git grep word in',
  'git grep word i*',
  'git grep word -- -n',
  'git diff -- -p f.txt | head -50',
  'git diff -- -- f.txt | head -50',
  'git diff f.txt -- -- | head -50',
  'git grep -e -- -fin/f.txt',
  'git grep -n word -- src -x',
  'git show a\\\\\ncd sub\ngit diff deep/f.txt x.txt',
  'git diff i\\\nn/f.txt f.txt',
  'git diff "i\\\nn/f.txt" f.txt',
  'git diff f.txt x\u00a0',
  "git grep word ':/in'",
  "git grep word ':(top)in'",
  'git grep word :in',
  'git -C /System/Volumes/Data<R>/outside grep word',
  'git grep word ../outside',
  'git show | head 5',
  'tail -5 5',
  'head -n 5 5',
  'wc 5',
  'wc --files0-from=5',
  'git show | xargs cat',
  'A=1 git show',
  'git show "open',
  'git show &&',
  'git commit -m x',
];

describe.each([
  ['a Read rule', { allow: ['Read(/<R>/outside/**)'] }],
  ['an Edit rule', { allow: ['Edit(/<R>/outside/**)'] }],
  ['a rule from the person’s home', { allow: ['Read(~/outside/**)'] }],
  ['a folder entry', { additionalDirectories: ['<R>/outside'] }],
  [
    'a folder entry by the data disk’s name',
    { additionalDirectories: ['/System/Volumes/Data<R>/outside'] },
  ],
  ['a relative folder entry', { additionalDirectories: ['../outside'] }],
])('%s against a shell command', (_name, permissions) => {
  it.each(ELSEWHERE)('leaves %s alone', async (command) => {
    expect(await asks(permissions, 'Bash', { command: at(command) })).toBe(false);
  });

  it.each(MAYBE)('asks about %s', async (command) => {
    expect(await asks(permissions, 'Bash', { command: at(command) })).toBe(true);
  });

  it('reads paths from where the shell stands now', async () => {
    const command = 'git diff deep/f.txt a.txt';
    expect(await asks(permissions, 'Bash', { command })).toBe(false);
    expect(await asks(permissions, 'Bash', { command }, path.join(folder, 'sub'))).toBe(true);
  });
});

describe('a file rule against Read', () => {
  const read = (rule: string, file: string) =>
    asks({ allow: [rule] }, 'Read', { file_path: at(file) });

  it.each([
    'Read(/<R>/outside/**)',
    'Read(/<R>//outside/**)',
    'Read(//<R>/outside/**)',
    'Read(/<R>/out[s]ide/**)',
    'Read(/<R>/outsid?/**)',
    'Read(/<R>/OUTSIDE/**)',
    'Read(~/outside/**)',
  ])('%s asks for a file under it, by any spelling', async (rule) => {
    expect(await read(rule, '<R>/outside/f.txt')).toBe(true);
    expect(await read(rule, '<R>/Outside/f.txt')).toBe(true);
    expect(await read(rule, '~/outside/f.txt')).toBe(true);
    expect(await read(rule, ' <R>/outside/f.txt')).toBe(true);
    expect(await read(rule, '/System/Volumes/Data<R>/outside/f.txt')).toBe(true);
    expect(await read(rule, '<R>/agent/in/f.txt')).toBe(true);
  });

  it('leaves a file elsewhere alone', async () => {
    expect(await read('Read(/<R>/outside/**)', '<R>/other/f.txt')).toBe(false);
    expect(await read('Read(/<R>/outside/**)', '<R>/outside-too/f.txt')).toBe(false);
  });

  it.each(['Read', 'Read(//**)', 'Read(**/f.txt)', 'Read(/<R>/x/../outside/**)'])(
    '%s asks for any file',
    async (rule) => {
      expect(await read(rule, '<R>/other/f.txt')).toBe(true);
    }
  );

  it('treats file rules as one family', async () => {
    expect(await read('Edit(/<R>/outside/**)', '<R>/outside/f.txt')).toBe(true);
    expect(await read('Edit(/<R>/outside/**)', '<R>/other/f.txt')).toBe(false);
    for (const rule of ['Edit', 'Edit(*)', 'Edit(**)']) {
      expect(await read(rule, '<R>/outside/f.txt'), rule).toBe(false);
    }
  });
});

it('asks about everything while a settings file cannot be read', async () => {
  fs.mkdirSync(path.join(folder, '.claude', 'settings.json'));
  expect(await asks({}, 'Bash', { command: 'git show' })).toBe(true);
});

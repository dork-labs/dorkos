/**
 * Files and searches that hand the turn outside words (DOR-5236): a path as the filesystem resolves
 * it, a search rooted at or above a folder of outside files, Claude Code's own temp folder, and
 * inputs that cannot be read.
 *
 * @vitest-environment node
 */
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { outsideFileTests } from '../outside-file-places.js';
import { toolReadsOutsideText } from '../outside-text-tools.js';
import { commandReadsOutsideText } from '../shell-outside-text.js';
import { madeUpHome, madeUpProject } from './made-up-home.js';

const AGENT = '/agents/wren';
const PLACE = { cwd: AGENT, agentHome: AGENT };
// A made-up home with a Downloads folder, so no test leans on the real home.
const { home: HOME, remove: removeHome } = madeUpHome(['Downloads']);

beforeEach(() => {
  vi.stubEnv('HOME', HOME);
  vi.stubEnv('DORK_HOME', '/made-up/dork-home');
});
afterAll(() => {
  removeHome();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('a path is also read as the filesystem resolves it', () => {
  let root: string;
  let project: string;
  beforeAll(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'outside-places-'));
    project = path.join(root, 'project');
    mkdirSync(project);
    writeFileSync(path.join(root, 'page.html'), 'made up');
    symlinkSync(path.join(root, 'page.html'), path.join(project, 'linked.html'));
  });
  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('a link in the working folder that leads into a folder of outside files marks', () => {
    const place = { cwd: project, agentHome: project };
    expect(outsideFileTests(place).holds(path.join(project, 'linked.html'))).toBe(true);
    expect(outsideFileTests(place).holds('./linked.html')).toBe(true);
    expect(commandReadsOutsideText('cat ./linked.html', place)).toBe(true);
  });

  const upper = (target: string) => target.toUpperCase();
  it.runIf(existsSync(upper(os.tmpdir())))('a temp file named in other letter case marks', () => {
    const file = path.join(root, 'page.html');
    expect(outsideFileTests(PLACE).holds(upper(file))).toBe(true);
    expect(toolReadsOutsideText('claude-code', 'Read', { file_path: upper(file) }, PLACE)).toBe(
      true
    );
  });
});

describe('the own-folder exemption', () => {
  it('a working folder that is the temp folder itself exempts nothing in it', () => {
    expect(outsideFileTests({ cwd: '/tmp', agentHome: '/tmp' }).holds('/tmp/page.html')).toBe(true);
  });

  it('room attachments copied into a tree mark even with no working folder known', () => {
    expect(outsideFileTests({}).holds('.dork/.temp/room-attachments/e1/a1.txt')).toBe(true);
  });
});

describe('a search rooted at or above a folder of outside files marks', () => {
  it.each([
    ['claude-code', 'Grep', { pattern: 'x', path: '~' }, PLACE],
    ['claude-code', 'Grep', { pattern: 'x' }, { cwd: HOME, agentHome: AGENT }],
    ['claude-code', 'Grep', { pattern: 'x', path: '/' }, PLACE],
    ['opencode', 'grep', { pattern: 'x' }, { cwd: HOME }],
    ['doe', 'search', { path: HOME, query: 'x' }, PLACE],
  ])('%s %s %o', (runtime, name, input, place) => {
    expect(toolReadsOutsideText(runtime, name, input, place)).toBe(true);
  });

  it.each([
    ['claude-code', 'Grep', { pattern: 'x' }, PLACE],
    ['claude-code', 'Grep', { pattern: 'x', path: 'src' }, PLACE],
    ['opencode', 'grep', { pattern: 'x', path: AGENT }, PLACE],
  ])('%s %s %o in the agent folder does not', (runtime, name, input, place) => {
    expect(toolReadsOutsideText(runtime, name, input, place)).toBe(false);
  });

  it.each([
    ['grep -r made-up ~', PLACE],
    ['grep -rn made-up', { cwd: HOME }],
    ['rg made-up', { cwd: HOME }],
    ['rg made-up /', PLACE],
    ['find / -name made-up', PLACE],
    ['find . -name made-up', { cwd: HOME }],
    ['fd made-up ~', PLACE],
  ])('%s', (command, place) => {
    expect(commandReadsOutsideText(command, place)).toBe(true);
  });

  it.each(['grep -rn TODO src', 'rg TODO', 'find . -name "*.md"', 'grep made-up ~/notes.md'])(
    '%s in the agent folder does not',
    (command) => {
      expect(commandReadsOutsideText(command, PLACE)).toBe(false);
    }
  );

  it('a folder of outside files reached only through a hidden folder does not', () => {
    const project = madeUpProject('made-up-project-');
    try {
      mkdirSync(path.join(project, '.dork', 'rooms'), { recursive: true });
      mkdirSync(path.join(project, 'dork-home', 'rooms'), { recursive: true });
      vi.stubEnv('DORK_HOME', path.join(project, '.dork'));
      expect(commandReadsOutsideText('rg made-up', { cwd: project })).toBe(false);
      vi.stubEnv('DORK_HOME', path.join(project, 'dork-home'));
      expect(commandReadsOutsideText('rg made-up', { cwd: project })).toBe(true);
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });
});

describe("the agent's own working folder is not a source by itself (fewer-asks §8.2.1)", () => {
  it('a file in a working folder under Downloads does not mark; one under a temp folder does', () => {
    const inTemp = mkdtempSync(path.join(os.tmpdir(), 'made-up-workdir-'));
    writeFileSync(path.join(inTemp, 'notes.md'), 'own words');
    const tempPlace = { cwd: inTemp, agentHome: inTemp };
    expect(
      toolReadsOutsideText('claude-code', 'Read', { file_path: `${inTemp}/notes.md` }, tempPlace)
    ).toBe(true);
    rmSync(inTemp, { recursive: true, force: true });
    const project = mkdtempSync(path.join(HOME, 'Downloads', 'made-up-workdir-'));
    try {
      writeFileSync(path.join(project, 'notes.md'), 'own words');
      const place = { cwd: project, agentHome: project };
      const read = (file: string) =>
        toolReadsOutsideText('claude-code', 'Read', { file_path: file }, place);
      expect(read(path.join(project, 'notes.md'))).toBe(false);
      expect(read(path.join(os.tmpdir(), 'made-up-dropped.txt'))).toBe(true);
      expect(read(path.join(HOME, 'Downloads', 'made-up.pdf'))).toBe(true);
      // A link inside the working folder to temp or Downloads still counts as a source.
      writeFileSync(path.join(HOME, 'Downloads', 'made-up.pdf'), 'their words');
      symlinkSync(path.join(HOME, 'Downloads', 'made-up.pdf'), path.join(project, 'dl.pdf'));
      expect(read(path.join(project, 'dl.pdf'))).toBe(true);
      const dropped = path.join(os.tmpdir(), `made-up-dropped-${process.pid}.txt`);
      writeFileSync(dropped, 'their words');
      symlinkSync(dropped, path.join(project, 'tmp.txt'));
      expect(read(path.join(project, 'tmp.txt'))).toBe(true);
      rmSync(dropped, { force: true });
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });
});

describe.skipIf(process.getuid === undefined)("Claude Code's own temp folder", () => {
  const uid = process.getuid?.() ?? 0;
  const session = '0b1c2d3e-4f50-4617-8a9b-0c1d2e3f4a5b';
  const own = `/tmp/claude-${uid}/-agents-wren/${session}`;
  const reads = (file: string) => [
    toolReadsOutsideText('claude-code', 'Read', { file_path: file }, PLACE),
    toolReadsOutsideText('claude-code', 'Bash', { command: `cat ${file}` }, PLACE),
  ];

  it("a read of the CLI's task output file for this project does not mark, once it is there", () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'made-up-cli-temp-'));
    try {
      vi.stubEnv('CLAUDE_CODE_TMPDIR', base);
      const tasks = path.join(base, `claude-${uid}`, '-agents-wren', session, 'tasks');
      mkdirSync(tasks, { recursive: true });
      writeFileSync(path.join(tasks, 'b1.output'), 'own output');
      expect(reads(path.join(tasks, 'b1.output'))).toEqual([false, false]);
      // The same name with no file behind it does not resolve, so it stays a source.
      expect(reads(path.join(tasks, 'b9.output'))).toEqual([true, true]);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('any other file in that folder marks: a scratch file, a deeper file, another shape', () => {
    for (const file of [
      `${own}/scratchpad/notes.md`,
      `${own}/tasks/b1.output/inner`,
      `${own}/tasks/b1.txt`,
      `${own}/notes.output`,
      `/tmp/claude-${uid}/-agents-wren/made-up-session/tasks/b1.output`,
    ]) {
      expect(reads(file)).toEqual([true, true]);
    }
  });

  it('a `..` out of the task folder marks', () => {
    expect(reads(`${own}/tasks/../../../elsewhere.output`)).toEqual([true, true]);
  });

  it('a task output file that is a link to elsewhere in the temp folder marks', () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'made-up-cli-temp-'));
    try {
      vi.stubEnv('CLAUDE_CODE_TMPDIR', base);
      const tasks = path.join(base, `claude-${uid}`, '-agents-wren', session, 'tasks');
      mkdirSync(tasks, { recursive: true });
      const target = path.join(base, 'dropped.txt');
      writeFileSync(target, 'made-up words');
      symlinkSync(target, path.join(tasks, 'b2.output'));
      writeFileSync(path.join(tasks, 'b3.output'), 'own output');
      expect(reads(path.join(tasks, 'b2.output'))).toEqual([true, true]);
      expect(reads(path.join(tasks, 'b3.output'))).toEqual([false, false]);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('a task output file anyone else could have put there marks', () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'made-up-cli-temp-'));
    try {
      vi.stubEnv('CLAUDE_CODE_TMPDIR', base);
      const top = path.join(base, `claude-${uid}`);
      const tasks = path.join(top, '-agents-wren', session, 'tasks');
      mkdirSync(tasks, { recursive: true });
      const output = path.join(tasks, 'b1.output');
      writeFileSync(output, 'own output');
      expect(reads(output)).toEqual([false, false]);
      // A second name for a file from elsewhere.
      const dropped = path.join(base, 'dropped.txt');
      writeFileSync(dropped, 'made-up words');
      linkSync(dropped, path.join(tasks, 'b2.output'));
      expect(reads(path.join(tasks, 'b2.output'))).toEqual([true, true]);
      // A folder on the way that others may write in.
      chmodSync(top, 0o777);
      expect(reads(output)).toEqual([true, true]);
      chmodSync(top, 0o700);
      chmodSync(tasks, 0o775);
      expect(reads(output)).toEqual([true, true]);
      chmodSync(tasks, 0o755);
      expect(reads(output)).toEqual([false, false]);
      // A folder with the file's name, and a session folder that is a link elsewhere.
      mkdirSync(path.join(tasks, 'b3.output'));
      expect(reads(path.join(tasks, 'b3.output'))).toEqual([true, true]);
      const away = path.join(base, 'away', 'tasks');
      mkdirSync(away, { recursive: true });
      writeFileSync(path.join(away, 'b4.output'), 'made-up words');
      const linked = '1b2c3d4e-5f60-4718-9a0b-1c2d3e4f5a6b';
      symlinkSync(path.dirname(away), path.join(top, '-agents-wren', linked));
      expect(reads(path.join(top, '-agents-wren', linked, 'tasks', 'b4.output'))).toEqual([
        true,
        true,
      ]);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("another project's folder, another runtime, or the folder above still marks", () => {
    const other = `/tmp/claude-${uid}/-agents-other/${session}/tasks/b1.output`;
    expect(toolReadsOutsideText('claude-code', 'Read', { file_path: other }, PLACE)).toBe(true);
    const file = `${own}/tasks/b1.output`;
    expect(toolReadsOutsideText('codex', 'Shell', { command: `cat ${file}` }, PLACE)).toBe(true);
    expect(toolReadsOutsideText('claude-code', 'Read', { file_path: '/tmp/x' }, PLACE)).toBe(true);
  });

  it("follows the CLI's own temp folder setting", () => {
    const cliTemp = mkdtempSync(path.join(os.tmpdir(), 'made-up-cli-temp-'));
    try {
      const tasks = path.join(cliTemp, `claude-${uid}`, '-agents-wren', session, 'tasks');
      mkdirSync(tasks, { recursive: true });
      const moved = path.join(tasks, 'b1.output');
      writeFileSync(moved, 'own output');
      const read = () => toolReadsOutsideText('claude-code', 'Read', { file_path: moved }, PLACE);
      expect(read()).toBe(true);
      vi.stubEnv('CLAUDE_CODE_TMPDIR', cliTemp);
      expect(read()).toBe(false);
    } finally {
      rmSync(cliTemp, { recursive: true, force: true });
    }
  });
});

describe('an input that cannot be read marks', () => {
  it.each([
    ['claude-code', 'Bash', '{"command":"curl x"'],
    ['claude-code', 'Bash', '{"command": 5}'],
    ['claude-code', 'Bash', { description: 'no command' }],
    ['codex', 'Shell', '[1, 2'],
    ['claude-code', 'Read', '{"file_path":'],
    ['opencode', 'grep', '{"pattern":'],
  ])('%s %s %o', (runtime, name, input) => {
    expect(toolReadsOutsideText(runtime, name, input, PLACE)).toBe(true);
  });

  it('plain text a shell tool is handed is read as the command', () => {
    expect(toolReadsOutsideText('claude-code', 'Bash', 'git status', PLACE)).toBe(false);
    expect(toolReadsOutsideText('claude-code', 'Bash', 'curl x', PLACE)).toBe(true);
  });
});

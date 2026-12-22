/**
 * An agent's own folder under a temp folder (spec `fewer-asks` §8.2.1): a read there stays clean
 * only for a path this user alone could have written; a folder under the home is judged as before.
 *
 * @vitest-environment node
 */
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toolReadsOutsideText } from '../outside-text-tools.js';
import { madeUpHome } from './made-up-home.js';

const { home: HOME, remove: removeHome } = madeUpHome(['Downloads']);

beforeEach(() => {
  vi.stubEnv('HOME', HOME);
  vi.stubEnv('DORK_HOME', '/made-up/dork-home');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
afterAll(() => {
  removeHome();
});

/** A working folder with a clean file, a hard link to a dropped file and a folder others may write. */
function makeProject(parent: string): { project: string; remove: () => void } {
  const project = mkdtempSync(path.join(parent, 'made-up-project-'));
  writeFileSync(path.join(project, 'notes.md'), 'own words');
  const dropped = path.join(parent, `made-up-dropped-${path.basename(project)}.txt`);
  writeFileSync(dropped, 'their words');
  linkSync(dropped, path.join(project, 'linked.md'));
  mkdirSync(path.join(project, 'shared'));
  writeFileSync(path.join(project, 'shared', 'notes.md'), 'their words');
  chmodSync(path.join(project, 'shared'), 0o777);
  return {
    project,
    remove: () => {
      rmSync(project, { recursive: true, force: true });
      rmSync(dropped, { force: true });
    },
  };
}

const reads = (project: string, file: string) =>
  toolReadsOutsideText(
    'claude-code',
    'Read',
    { file_path: path.join(project, file) },
    { cwd: project, agentHome: project }
  );

describe.skipIf(process.getuid === undefined)("an agent's own folder under a temp folder", () => {
  it('a file only this user could have written, or could make, stays clean', () => {
    const { project, remove } = makeProject(os.tmpdir());
    try {
      expect(reads(project, 'notes.md')).toBe(false);
      expect(reads(project, 'not-yet/notes.md')).toBe(false);
    } finally {
      remove();
    }
  });

  it('a hard link, or a folder others may write in, marks', () => {
    const { project, remove } = makeProject(os.tmpdir());
    try {
      expect(reads(project, 'linked.md')).toBe(true);
      expect(reads(project, 'shared/notes.md')).toBe(true);
      expect(reads(project, 'shared/not-yet.md')).toBe(true);
      chmodSync(project, 0o775);
      expect(reads(project, 'notes.md')).toBe(true);
      expect(reads(project, 'not-yet.md')).toBe(true);
    } finally {
      remove();
    }
  });

  it('a file others may write marks', () => {
    const { project, remove } = makeProject(os.tmpdir());
    try {
      writeFileSync(path.join(project, 'open.md'), 'their words');
      chmodSync(path.join(project, 'open.md'), 0o666);
      expect(reads(project, 'open.md')).toBe(true);
    } finally {
      remove();
    }
  });

  it('a link that leads nowhere yet marks', () => {
    const { project, remove } = makeProject(os.tmpdir());
    try {
      symlinkSync(path.join(os.tmpdir(), `made-up-later-${process.pid}`), path.join(project, 'l'));
      expect(reads(project, 'l')).toBe(true);
    } finally {
      remove();
    }
  });

  it('a search or wildcard over a tree with anyone else’s file in it marks', () => {
    const { project, remove } = makeProject(os.tmpdir());
    const place = { cwd: project, agentHome: project };
    const tool = (name: string, input: object) =>
      toolReadsOutsideText('claude-code', name, input, place);
    try {
      expect(tool('Grep', { pattern: 'x' })).toBe(true);
      expect(tool('Grep', { pattern: 'x', path: project })).toBe(true);
      expect(tool('Bash', { command: 'rg x' })).toBe(true);
      expect(tool('Bash', { command: `cat ${project}/*/notes.md` })).toBe(true);
      // The same searches over a tree only this user wrote stay clean.
      rmSync(path.join(project, 'shared'), { recursive: true, force: true });
      rmSync(path.join(project, 'linked.md'), { force: true });
      expect(tool('Grep', { pattern: 'x' })).toBe(false);
      expect(tool('Bash', { command: 'rg x' })).toBe(false);
      expect(tool('Bash', { command: `cat ${project}/*/notes.md` })).toBe(false);
    } finally {
      remove();
    }
  });

  it('a wildcard through a link to anyone else’s file or folder marks', () => {
    const { project, remove } = makeProject(os.tmpdir());
    const theirs = mkdtempSync(path.join(os.tmpdir(), 'made-up-theirs-'));
    const tool = (command: string) =>
      toolReadsOutsideText(
        'claude-code',
        'Bash',
        { command },
        { cwd: project, agentHome: project }
      );
    try {
      rmSync(path.join(project, 'shared'), { recursive: true, force: true });
      rmSync(path.join(project, 'linked.md'), { force: true });
      writeFileSync(path.join(theirs, 'x'), 'their words');
      symlinkSync(theirs, path.join(project, 'dl'));
      // Theirs to write in: a link to it, or to a file in it, is someone else's words.
      chmodSync(theirs, 0o777);
      expect(tool('cat */x')).toBe(true);
      chmodSync(theirs, 0o700);
      expect(tool('rg x')).toBe(false);
      // A wildcard reads through the link, into a temp folder that is not the agent's own.
      expect(tool('cat */x')).toBe(true);
      writeFileSync(path.join(theirs, 'open'), 'their words');
      chmodSync(path.join(theirs, 'open'), 0o666);
      symlinkSync(path.join(theirs, 'open'), path.join(project, 'fl'));
      expect(tool('cat f*')).toBe(true);
    } finally {
      remove();
      rmSync(theirs, { recursive: true, force: true });
    }
  });

  it('a missing path whose nearest folder is the temp folder itself marks', () => {
    const project = path.join(os.tmpdir(), `made-up-not-made-${process.pid}`);
    expect(reads(project, 'notes.md')).toBe(true);
  });

  it('a missing path whose nearest folder someone else could write in marks', () => {
    const { project, remove } = makeProject(os.tmpdir());
    try {
      chmodSync(path.join(project, 'shared'), 0o775);
      expect(reads(project, 'shared/not-yet.md')).toBe(true);
      chmodSync(path.join(project, 'shared'), 0o755);
      expect(reads(project, 'shared/not-yet.md')).toBe(false);
      vi.spyOn(process, 'getuid').mockReturnValue(process.getuid!() + 1);
      expect(reads(project, 'not-yet.md')).toBe(true);
    } finally {
      remove();
    }
  });

  it('a temp folder others may write in, without the sticky bit, marks', () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'made-up-cli-temp-'));
    try {
      vi.stubEnv('CLAUDE_CODE_TMPDIR', base);
      const { project } = makeProject(base);
      expect(reads(project, 'notes.md')).toBe(false);
      chmodSync(base, 0o777);
      expect(reads(project, 'notes.md')).toBe(true);
      chmodSync(base, 0o1777);
      expect(reads(project, 'notes.md')).toBe(false);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('a link that loops, or leads out of the temp folders, marks a search', () => {
    const { project, remove } = makeProject(os.tmpdir());
    const rg = () =>
      toolReadsOutsideText(
        'claude-code',
        'Bash',
        { command: 'rg x' },
        { cwd: project, agentHome: project }
      );
    try {
      rmSync(path.join(project, 'shared'), { recursive: true, force: true });
      rmSync(path.join(project, 'linked.md'), { force: true });
      symlinkSync('loop', path.join(project, 'loop'));
      expect(rg()).toBe(true);
      rmSync(path.join(project, 'loop'));
      symlinkSync(HOME, path.join(project, 'home'));
      expect(rg()).toBe(true);
    } finally {
      remove();
    }
  });

  it('a tree too big to look through marks', () => {
    const { project, remove } = makeProject(os.tmpdir());
    try {
      rmSync(path.join(project, 'shared'), { recursive: true, force: true });
      rmSync(path.join(project, 'linked.md'), { force: true });
      const rg = () =>
        toolReadsOutsideText(
          'claude-code',
          'Bash',
          { command: 'rg x' },
          { cwd: project, agentHome: project }
        );
      expect(rg()).toBe(false);
      for (let at = 0; at <= 2000; at += 1) writeFileSync(path.join(project, `f${at}`), '');
      expect(rg()).toBe(true);
    } finally {
      remove();
    }
  });

  it('a folder another user owns marks', () => {
    const { project, remove } = makeProject(os.tmpdir());
    try {
      const uid = process.getuid!();
      vi.spyOn(process, 'getuid').mockReturnValue(uid + 1);
      expect(reads(project, 'notes.md')).toBe(true);
    } finally {
      remove();
    }
  });

  it('naming the folder, or many of its files, reads only what is named', () => {
    const { project, remove } = makeProject(os.tmpdir());
    const tool = (name: string, input: object) =>
      toolReadsOutsideText('claude-code', name, input, { cwd: project, agentHome: project });
    try {
      rmSync(path.join(project, 'shared'), { recursive: true, force: true });
      for (let at = 0; at < 70; at += 1) writeFileSync(path.join(project, `n${at}.md`), 'own');
      // A hard-linked file elsewhere in the tree is not read by naming the folder.
      for (const command of ['git status', `git -C ${project} log`, 'ls .', `cd ${project}`]) {
        expect(tool('Bash', { command })).toBe(false);
      }
      expect(tool('Shell', { command: 'git status', cwd: project })).toBe(false);
      // A wildcard over many of its own files, and many files named one by one.
      rmSync(path.join(project, 'linked.md'), { force: true });
      expect(tool('Bash', { command: 'cat *.md' })).toBe(false);
      const named = Array.from({ length: 40 }, (_, at) => `./n${at}.md`).join(' ');
      expect(tool('Bash', { command: `cat ${named}` })).toBe(false);
      // A search still reads the whole tree.
      writeFileSync(path.join(os.tmpdir(), `made-up-other-${path.basename(project)}`), 'theirs');
      linkSync(
        path.join(os.tmpdir(), `made-up-other-${path.basename(project)}`),
        path.join(project, 'deep.md')
      );
      expect(tool('Bash', { command: 'grep -r x .' })).toBe(true);
    } finally {
      rmSync(path.join(os.tmpdir(), `made-up-other-${path.basename(project)}`), { force: true });
      remove();
    }
  });

  it('a folder under the home is judged as before', () => {
    const { project, remove } = makeProject(path.join(HOME, 'Downloads'));
    try {
      for (const file of ['notes.md', 'linked.md', 'shared/notes.md']) {
        expect(reads(project, file)).toBe(false);
      }
    } finally {
      remove();
    }
  });
});

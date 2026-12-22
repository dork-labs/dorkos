/**
 * An agent's own folder under a temp folder (spec `fewer-asks` §8.2.1): a read there stays clean
 * only for a path this user alone could have written; a folder under the home is judged as before.
 *
 * @vitest-environment node
 */
import { chmodSync, linkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

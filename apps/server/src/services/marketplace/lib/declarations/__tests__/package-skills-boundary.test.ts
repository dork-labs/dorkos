/**
 * plugin.json's `skills` and `commands` name folders the install card walks
 * for skill files (DOR-2642). A folder outside the package, by its spelling or
 * through a link, is never walked: it is listed as declared, reads as
 * unreadable, and so leaves the package unapprovable. Files outside are never
 * named on the card.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readPackageSkills } from '../package-skills.js';

let tmp: string;
let pkg: string;
let outside: string;

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pkg-skills-boundary-')));
  pkg = path.join(tmp, 'pkg');
  outside = path.join(tmp, 'outside');
  await fs.mkdir(path.join(outside, 'secret'), { recursive: true });
  await fs.writeFile(path.join(outside, 'secret', 'SKILL.md'), '---\nname: secret\n---\n');
  await fs.writeFile(path.join(outside, 'notes.md'), '# notes\n');
  await fs.mkdir(pkg, { recursive: true });
});

afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

/** Every path the card names, readable or not. */
function namedPaths(found: Awaited<ReturnType<typeof readPackageSkills>>): string[] {
  return [...found.unreadable.map((u) => u.path), ...found.skillTools.map((t) => t.source)];
}

describe('readPackageSkills: declared folders stay inside the package', () => {
  it.each([
    ['skills', '..'],
    ['skills', '../outside'],
    ['commands', '../outside'],
    ['commands', path.join('..', '..', '..', '..', '..', '..')],
  ])('lists plugin.json %s "%s" as unreadable and walks nothing outside', async (key, dir) => {
    const found = await readPackageSkills(pkg, { [key]: dir });

    expect(found.unreadable).toContainEqual({ path: path.posix.normalize(dir) });
    expect(namedPaths(found).some((p) => p.includes('secret') || p.includes('notes'))).toBe(false);
  });

  it('walks nothing through a folder inside the package that links outside', async () => {
    await fs.symlink(outside, path.join(pkg, 'linked'));

    const found = await readPackageSkills(pkg, { skills: './linked', commands: 'linked' });

    expect(found.unreadable.map((u) => u.path)).toEqual(['linked']);
    expect(namedPaths(found).some((p) => p.includes('secret') || p.includes('notes'))).toBe(false);
  });

  it('still reads a declared folder inside the package', async () => {
    await fs.mkdir(path.join(pkg, 'extra', 'tidy'), { recursive: true });
    await fs.writeFile(
      path.join(pkg, 'extra', 'tidy', 'SKILL.md'),
      '---\nname: tidy\nallowed-tools: Bash(ls)\n---\n'
    );

    const found = await readPackageSkills(pkg, { skills: './extra' });

    expect(found.unreadable).toEqual([]);
    expect(found.skillTools).toEqual([
      { source: 'extra/tidy/SKILL.md', skill: 'tidy', tools: ['Bash(ls)'] },
    ]);
  });
});

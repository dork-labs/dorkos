/**
 * A wildcard over an agent's own folder reads through the links in it, so each link it opens is
 * judged by where it leads (spec `fewer-asks` §8.2.1), wherever the own folder is.
 *
 * @vitest-environment node
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toolReadsOutsideText } from '../outside-text-tools.js';
import { madeUpHome } from './made-up-home.js';

const { home: HOME, remove: removeHome } = madeUpHome(['Downloads/dropped', 'projects']);

beforeEach(() => {
  vi.stubEnv('HOME', HOME);
  vi.stubEnv('DORK_HOME', '/made-up/dork-home');
});
afterEach(() => {
  vi.unstubAllEnvs();
});
afterAll(() => {
  removeHome();
});

describe("a wildcard over an agent's own folder under the home", () => {
  let project: string;
  const marks = (command: string) =>
    toolReadsOutsideText('claude-code', 'Bash', { command }, { cwd: project, agentHome: project });

  beforeEach(() => {
    project = mkdtempSync(path.join(HOME, 'projects', 'made-up-'));
    writeFileSync(path.join(project, 'notes.md'), 'own words');
    mkdirSync(path.join(project, 'docs'));
    writeFileSync(path.join(project, 'docs', 'x'), 'own words');
    writeFileSync(path.join(HOME, 'Downloads', 'dropped', 'x'), 'their words');
  });
  afterEach(() => {
    rmSync(project, { recursive: true, force: true });
  });

  it('reads clean when no link leads out', () => {
    expect(marks('cat */x')).toBe(false);
    symlinkSync('notes.md', path.join(project, 'alias.md'));
    expect(marks('cat *.md')).toBe(false);
  });

  it('marks through a link to a folder of outside files', () => {
    symlinkSync(path.join(HOME, 'Downloads', 'dropped'), path.join(project, 'dl'));
    expect(marks('cat */x')).toBe(true);
    expect(marks(`cat ${project}/*/x`)).toBe(true);
    expect(marks('rg -L x')).toBe(true);
    // A search that does not follow links never reads through one.
    expect(marks('rg x')).toBe(false);
  });

  it('marks a link that leads nowhere it can resolve', () => {
    symlinkSync('missing-target', path.join(project, 'gone.md'));
    expect(marks('cat *.md')).toBe(true);
  });

  it('marks past the link cap', () => {
    for (let at = 0; at <= 2000; at += 1) {
      symlinkSync('notes.md', path.join(project, `l${at}.md`));
    }
    expect(marks('cat *.md')).toBe(true);
  });
});

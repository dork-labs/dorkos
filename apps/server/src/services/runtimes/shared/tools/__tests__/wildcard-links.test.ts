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

  it('marks a link to a folder above a folder of outside files, read on below it', () => {
    symlinkSync(HOME, path.join(project, 'h'));
    expect(marks('cat */Downloads/dropped/x')).toBe(true);
    expect(marks('cat h/*/dropped/x')).toBe(true);
  });

  it('marks through a link to the folder above, into another folder there', () => {
    const sibling = mkdtempSync(path.join(HOME, 'projects', 'made-up-sibling-'));
    try {
      symlinkSync(path.join(HOME, 'Downloads', 'dropped'), path.join(sibling, 'dl'));
      symlinkSync(path.dirname(project), path.join(project, 'up'));
      expect(marks('cat */*/dl/x')).toBe(true);
    } finally {
      rmSync(sibling, { recursive: true, force: true });
    }
  });

  it('marks a bracket pattern that may match the link', () => {
    symlinkSync(path.join(HOME, 'Downloads', 'dropped'), path.join(project, 'dl'));
    symlinkSync(path.join(HOME, 'Downloads', 'dropped'), path.join(project, 'd'));
    expect(marks('cat [[:alpha:]]*/x')).toBe(true);
    expect(marks('cat [!]x]/x')).toBe(true);
  });

  it('marks a wildcard that starts above the own folder and opens into it', () => {
    symlinkSync(path.join(HOME, 'Downloads', 'dropped'), path.join(project, 'dl'));
    const name = path.basename(project);
    expect(marks(`cat ${path.dirname(project)}/${name.slice(0, -1)}?/dl/x`)).toBe(true);
  });

  it("does not judge a sibling folder's links from a base above the own folder", () => {
    const sibling = mkdtempSync(path.join(HOME, 'projects', 'made-up-sibling-'));
    try {
      symlinkSync(path.join(HOME, 'Downloads', 'dropped'), path.join(sibling, 'dl'));
      expect(marks(`cat ${path.dirname(project)}/*/*/x`)).toBe(false);
    } finally {
      rmSync(sibling, { recursive: true, force: true });
    }
  });

  it('takes a `..` after a link on disk, where the link leads', () => {
    mkdirSync(path.join(HOME, 'Downloads', 'dropped', 'inner'), { recursive: true });
    writeFileSync(path.join(HOME, 'Downloads', 'dropped', 'y'), 'their words');
    symlinkSync(path.join(HOME, 'Downloads', 'dropped', 'inner'), path.join(project, 'dl'));
    for (const command of ['cat dl/../y', 'cat ./dl/../y', 'cat d*/../y', 'cat {dl,zz}/../y']) {
      expect(marks(command)).toBe(true);
    }
    const read = (file: string) =>
      toolReadsOutsideText(
        'claude-code',
        'Read',
        { file_path: `${project}/${file}` },
        { cwd: project, agentHome: project }
      );
    expect(read('dl/../y')).toBe(true);
    // A `~` path keeps its `..` to be taken on disk.
    const tilde = `~/${path.relative(HOME, project)}/dl/../y`;
    expect(
      toolReadsOutsideText(
        'claude-code',
        'Read',
        { file_path: tilde },
        { cwd: project, agentHome: project }
      )
    ).toBe(true);
    // A `.` or an empty part between the link and its `..` climbs the same way.
    for (const command of ['cat dl/./../y', 'cat dl//../y', 'cat dl/.//../y']) {
      expect(marks(command)).toBe(true);
    }
    expect(read('dl/./../y')).toBe(true);
    // A `cd` into the link, then a `..`, climbs from where the link leads.
    for (const command of ['cd dl; cat ../y', 'cd dl && cat ./../y']) {
      expect(marks(command)).toBe(true);
    }
    // A `..` through an ordinary folder stays where it is.
    expect(marks('cat docs/../notes.md')).toBe(false);
    expect(read('docs/../notes.md')).toBe(false);
  });

  it('follows a link that comes after the last `..`', () => {
    const other = mkdtempSync(path.join(HOME, 'projects', 'made-up-other-'));
    try {
      mkdirSync(path.join(other, 'sub'));
      symlinkSync(path.join(HOME, 'Downloads', 'dropped'), path.join(other, 'z'));
      symlinkSync(path.join(other, 'sub'), path.join(project, 'dl'));
      const read = toolReadsOutsideText(
        'claude-code',
        'Read',
        { file_path: `${project}/dl/../z/x` },
        { cwd: project, agentHome: project }
      );
      expect(read).toBe(true);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it('reads past links that stay home, and hidden names a pattern does not spell', () => {
    mkdirSync(path.join(project, 'store', 'pkg'), { recursive: true });
    mkdirSync(path.join(project, 'node_modules'));
    for (let at = 0; at <= 2000; at += 1) {
      symlinkSync(path.join(project, 'store', 'pkg'), path.join(project, 'node_modules', `p${at}`));
    }
    expect(marks('cat **/*.md')).toBe(false);
    mkdirSync(path.join(project, '.cache', 'dl'), { recursive: true });
    expect(marks('cat */x')).toBe(false);
    // A word that only names an option, or text that looks like a flag, sets nothing.
    for (const command of [
      'rg dotglob src',
      'rg -n dotglob scripts/check.sh',
      "jq '.options[0].name' package.json",
      "git commit -m 'docs: link [ADR](decisions/261124-Decision.md)'",
    ]) {
      expect(marks(command)).toBe(false);
    }
    for (const command of [
      'shopt -s dotglob; cat */x',
      'GLOBIGNORE=q; cat */x',
      'cat */x(D)',
      'unsetopt NO_GLOB_DOTS; cat */x',
      'setopt g_l_o_b_dots; cat */x',
      'options[globdots]=on; cat */x',
      "env BASHOPTS=dotglob bash -c 'cat */x'",
      'cat @(.cache)/x',
      'GLOBIGNORE+=x; cat */*/*',
      'read GLOBIGNORE <<< x; cat */x',
      '\\shopt -s dotglob; cat */x',
      "'shopt' -s dotglob; cat */x",
      "eval 'shopt -s dotglob'; cat */x",
      'cat */x(D)>/dev/null',
      'options+=(globdots on); cat */x',
    ]) {
      expect(marks(command)).toBe(true);
    }
    // A hidden link is judged too: a person's shell may be set to open hidden names.
    symlinkSync(path.join(HOME, 'Downloads', 'dropped'), path.join(project, '.dl'));
    expect(marks('cat */x')).toBe(true);
  });

  it('marks a link inside the own folder that leads into a folder of outside words in it', () => {
    const attachments = path.join(project, '.dork', '.temp', 'room-attachments', 'r1');
    mkdirSync(attachments, { recursive: true });
    writeFileSync(path.join(attachments, 'x'), 'their words');
    symlinkSync(attachments, path.join(project, 'files'));
    expect(marks('cat */x')).toBe(true);
    // An own folder that is the whole home, holding Downloads.
    const nested = path.join(HOME, 'projects', `made-up-a-${path.basename(project)}`);
    mkdirSync(nested);
    try {
      symlinkSync(path.join(HOME, 'Downloads', 'dropped'), path.join(nested, 'dl'));
      const asHome = (command: string) =>
        toolReadsOutsideText('claude-code', 'Bash', { command }, { cwd: HOME, agentHome: HOME });
      expect(asHome(`cat projects/${path.basename(nested)}/*/x`)).toBe(true);
    } finally {
      rmSync(nested, { recursive: true, force: true });
    }
  });

  it('marks zsh ***, which follows links all the way down, and a walk past its time', () => {
    expect(marks('cat ***/x')).toBe(true);
    const now = Date.now();
    let calls = 0;
    // The budget is set at the first look; every look after it is past its time.
    vi.spyOn(Date, 'now').mockImplementation(() => now + (calls++ === 0 ? 0 : 10_000));
    try {
      expect(marks('cat */x')).toBe(true);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('marks a link that leads nowhere it can resolve', () => {
    symlinkSync('missing-target', path.join(project, 'gone.md'));
    expect(marks('cat *.md')).toBe(true);
  });

  it('marks past the cap on links out of the own folder', () => {
    const other = mkdtempSync(path.join(HOME, 'projects', 'made-up-other-'));
    try {
      writeFileSync(path.join(other, 'notes.md'), 'own words');
      for (let at = 0; at <= 2000; at += 1) {
        symlinkSync(path.join(other, 'notes.md'), path.join(project, `l${at}.md`));
      }
      expect(marks('cat *.md')).toBe(true);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });
});

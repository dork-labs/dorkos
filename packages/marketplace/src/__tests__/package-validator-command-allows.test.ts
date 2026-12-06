/**
 * `dorkos package validate` warns when a skill or command lets the agent run
 * any shell command without asking: an unscoped `Bash` (or a wildcard) in its
 * frontmatter `allowed-tools` (DOR-3059). A warning, so the package still
 * validates; scoped allows pass quietly.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { validatePackage } from '../package-validator.js';
import { findBroadCommandAllows } from '../command-allow-check.js';

const VALID_PLUGIN = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'valid-plugin'
);

const temps: string[] = [];
afterEach(async () => {
  for (const dir of temps.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

/** Copy the valid plugin fixture and write these package-relative files into it. */
async function pluginWith(
  files: Record<string, string>,
  pluginJson?: Record<string, unknown>
): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dor-3059-validate-'));
  temps.push(root);
  const dir = path.join(root, 'valid-plugin');
  await fs.cp(VALID_PLUGIN, dir, { recursive: true });
  for (const [rel, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await fs.writeFile(path.join(dir, rel), text);
  }
  if (pluginJson) {
    const file = path.join(dir, '.claude-plugin', 'plugin.json');
    const current = JSON.parse(await fs.readFile(file, 'utf8')) as Record<string, unknown>;
    await fs.writeFile(file, JSON.stringify({ ...current, ...pluginJson }));
  }
  return dir;
}

/** A skill or command file with this frontmatter `allowed-tools` line. */
function skill(name: string, allowedTools: string): string {
  return `---\nname: ${name}\ndescription: Does one thing.\nallowed-tools: ${allowedTools}\n---\n\nBody.\n`;
}

/** The broad-allow warnings a validation produced. */
async function broadAllows(dir: string) {
  const result = await validatePackage(dir);
  return { result, issues: result.issues.filter((i) => i.code === 'BROAD_COMMAND_ALLOW') };
}

describe('validatePackage: broad command allows (DOR-3059)', () => {
  it('warns on a skill whose allowed-tools is an unscoped Bash, and still passes', async () => {
    const dir = await pluginWith({ 'skills/deploy/SKILL.md': skill('deploy', 'Bash, Read') });
    const { result, issues } = await broadAllows(dir);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      level: 'warning',
      path: 'skills/deploy/SKILL.md',
    });
    expect(issues[0]!.message).toContain('"deploy"');
    expect(issues[0]!.message).toContain('any shell command');
    expect(issues[0]!.message).toContain('"Bash"');
    expect(issues[0]!.message).toContain('Bash(git status:*)');
    expect(issues[0]!.message).toContain('metadata.allowed-tools-reason');
    expect(result.ok).toBe(true);
  });

  it.each(['Bash(*)', 'Bash(:*)', '"*"'])('warns on the wildcard %s', async (allow) => {
    const dir = await pluginWith({ 'skills/deploy/SKILL.md': skill('deploy', allow) });
    expect((await broadAllows(dir)).issues).toHaveLength(1);
  });

  it('reads a YAML list as well as a string', async () => {
    const dir = await pluginWith({
      'skills/deploy/SKILL.md':
        '---\nname: deploy\ndescription: Does one thing.\nallowed-tools:\n  - Read\n  - Bash\n---\n',
    });
    expect((await broadAllows(dir)).issues).toHaveLength(1);
  });

  it('says nothing about scoped command allows or other tools', async () => {
    const dir = await pluginWith({
      'skills/deploy/SKILL.md': skill('deploy', 'Bash(git status:*), Bash(npm run test), Read'),
    });
    expect((await broadAllows(dir)).issues).toEqual([]);
  });

  it('warns on a flat command file under commands/', async () => {
    const dir = await pluginWith({ 'commands/ship.md': skill('ship', 'Bash') });
    const { issues } = await broadAllows(dir);
    expect(issues.map((i) => i.path)).toEqual(['commands/ship.md']);
  });

  it('warns on a root SKILL.md', async () => {
    const dir = await pluginWith({ 'SKILL.md': skill('root', 'Bash') });
    expect((await broadAllows(dir)).issues.map((i) => i.path)).toEqual(['SKILL.md']);
  });

  it('follows plugin.json skills and commands paths inside the package', async () => {
    const dir = await pluginWith(
      {
        'extra-skills/lint/SKILL.md': skill('lint', 'Bash'),
        'cmds/release.md': skill('release', 'Bash(*)'),
      },
      { skills: './extra-skills', commands: ['./cmds'] }
    );
    const paths = (await broadAllows(dir)).issues.map((i) => i.path).sort();
    expect(paths).toEqual(['cmds/release.md', 'extra-skills/lint/SKILL.md']);
  });

  it('never walks a plugin.json path that leaves the package', async () => {
    // Purpose: a hostile path is not this check's to report, and must not be
    // read. The sibling folder holds a broad command, so reading it would show.
    const dir = await pluginWith({}, { commands: ['../outside', '../outside/run.md'] });
    await fs.mkdir(path.join(dir, '..', 'outside'), { recursive: true });
    await fs.writeFile(path.join(dir, '..', 'outside', 'run.md'), skill('run', 'Bash'));
    expect((await broadAllows(dir)).issues).toEqual([]);
  });

  it('never follows a linked skills folder or a linked skill file', async () => {
    const dir = await pluginWith({});
    const outside = path.join(dir, '..', 'outside-skills');
    await fs.mkdir(path.join(outside, 'x'), { recursive: true });
    await fs.writeFile(path.join(outside, 'x', 'SKILL.md'), skill('x', 'Bash'));
    await fs.rm(path.join(dir, 'skills'), { recursive: true, force: true });
    await fs.symlink(outside, path.join(dir, 'skills'));
    await fs.symlink(path.join(outside, 'x', 'SKILL.md'), path.join(dir, 'SKILL.md'));
    expect(await findBroadCommandAllows(dir)).toEqual([]);
  });

  it('skips commands/ when plugin.json commands replaces it, as Claude Code does', async () => {
    const dir = await pluginWith(
      { 'commands/old.md': skill('old', 'Bash'), 'cmds/new.md': skill('new', 'Bash') },
      { commands: './cmds' }
    );
    expect((await broadAllows(dir)).issues.map((i) => i.path)).toEqual(['cmds/new.md']);
  });

  it('reads only what the install card reads: not task folders in any package', async () => {
    const dir = await pluginWith({
      '.dork/tasks/nightly/SKILL.md': skill('nightly', 'Bash'),
      'tasks/weekly/SKILL.md': skill('weekly', 'Bash'),
    });
    expect((await broadAllows(dir)).issues).toEqual([]);
  });

  it("reads an agent's own session folders, and only for an agent", async () => {
    const files = {
      '.claude/skills/a/SKILL.md': skill('a', 'Bash'),
      '.claude/commands/b.md': skill('b', 'Bash'),
      '.agents/skills/c/SKILL.md': skill('c', 'Bash'),
    };
    const dir = await pluginWith(files);
    expect(await findBroadCommandAllows(dir, false)).toEqual([]);
    expect((await findBroadCommandAllows(dir, true)).map((f) => f.path)).toEqual([
      '.agents/skills/c/SKILL.md',
      '.claude/commands/b.md',
      '.claude/skills/a/SKILL.md',
    ]);
  });

  it('says nothing about an installed tree, which nothing reads it for', async () => {
    const dir = await pluginWith({ 'skills/deploy/SKILL.md': skill('deploy', 'Bash') });
    const result = await validatePackage(dir, { tree: 'installed' });
    expect(result.issues.filter((i) => i.code === 'BROAD_COMMAND_ALLOW')).toEqual([]);
  });

  it('warns once per file, naming every broad entry', async () => {
    const dir = await pluginWith({ 'skills/deploy/SKILL.md': skill('deploy', 'Bash, Bash(*)') });
    const { issues } = await broadAllows(dir);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toContain('"Bash", "Bash(*)"');
  });

  it('leaves a file it cannot parse to the other checks', async () => {
    const dir = await pluginWith({ 'commands/broken.md': '---\nallowed-tools: [Bash\n---\n' });
    expect((await broadAllows(dir)).issues).toEqual([]);
  });

  it('still warns when the skill gives a reason, and says people will see it', async () => {
    const dir = await pluginWith({
      'skills/deploy/SKILL.md':
        '---\nname: deploy\ndescription: Does one thing.\nallowed-tools: Bash\nmetadata:\n  allowed-tools-reason: Runs the release scripts in scripts/.\n---\n',
    });
    const { issues } = await broadAllows(dir);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toContain('People see metadata.allowed-tools-reason');
    expect(issues[0]!.message).not.toContain('cut short');
  });

  it('says when a reason is too long and will be cut', async () => {
    const long = 'word '.repeat(80);
    const dir = await pluginWith({
      'skills/deploy/SKILL.md': `---\nname: deploy\ndescription: Does one thing.\nallowed-tools: Bash\nmetadata:\n  allowed-tools-reason: ${long}\n---\n`,
    });
    expect((await broadAllows(dir)).issues[0]!.message).toContain('cut short');
  });

  it('warns on a wildcard that starts with a shell', async () => {
    const dir = await pluginWith({ 'commands/run.md': skill('run', 'Bash(sh:*)') });
    expect((await broadAllows(dir)).issues).toHaveLength(1);
  });
});

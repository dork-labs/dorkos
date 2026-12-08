/**
 * A skill or command may say why it needs its `allowed-tools` in
 * `metadata.allowed-tools-reason` (DOR-3059). The preview carries it, on one
 * line and cut short, so the install card can show it as the package's words.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ALLOW_REASON_MAX_CHARS } from '@dorkos/marketplace';
import { readPackageSkills } from '../package-skills.js';

let pkg: string;

beforeEach(async () => {
  pkg = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pkg-skills-reason-')));
  await fs.mkdir(path.join(pkg, 'commands'), { recursive: true });
});

afterEach(async () => {
  await fs.rm(pkg, { recursive: true, force: true });
});

/** Write `commands/deploy.md` with these frontmatter lines. */
async function command(...frontmatter: string[]): Promise<void> {
  await fs.writeFile(
    path.join(pkg, 'commands', 'deploy.md'),
    ['---', ...frontmatter, '---', 'Deploy.'].join('\n')
  );
}

describe('readPackageSkills: a skill’s reason for its tools', () => {
  it('carries the reason on one line', async () => {
    await command(
      'allowed-tools: Bash',
      'metadata:',
      '  allowed-tools-reason: |',
      '    Runs the release',
      '    scripts.'
    );
    const found = await readPackageSkills(pkg, undefined);
    expect(found.skillTools).toEqual([
      {
        source: 'commands/deploy.md',
        skill: 'deploy',
        tools: ['Bash'],
        reason: 'Runs the release scripts.',
      },
    ]);
  });

  it('cuts a long reason short', async () => {
    await command('allowed-tools: Bash', 'metadata:', `  allowed-tools-reason: ${'x'.repeat(500)}`);
    const [entry] = (await readPackageSkills(pkg, undefined)).skillTools;
    expect(Array.from(entry!.reason!)).toHaveLength(ALLOW_REASON_MAX_CHARS);
  });

  it('leaves the field off when there is no reason', async () => {
    await command('allowed-tools: Bash');
    const [entry] = (await readPackageSkills(pkg, undefined)).skillTools;
    expect(entry).not.toHaveProperty('reason');
  });
});

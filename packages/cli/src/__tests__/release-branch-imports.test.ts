import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it, onTestFinished } from 'vitest';

// CI runs main's copy of scripts/release-branch/ out of a temp folder, with no
// install (DOR-4639), so the folder may import only itself and node: builtins.
const dir = fileURLToPath(new URL('../../scripts/release-branch/', import.meta.url));

it('scripts/release-branch imports only its own files and node: builtins', async () => {
  const files = (await readdir(dir)).filter((name) => name.endsWith('.ts'));
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    const source = await readFile(dir + file, 'utf8');
    const specifiers = [...source.matchAll(/\bfrom\s+'([^']+)'|\bimport\(\s*'([^']+)'/g)].map(
      (match) => match[1] ?? match[2]
    );
    for (const spec of specifiers)
      expect(spec, `${file} imports ${spec}`).toMatch(/^(node:[a-z/_]+|\.\/[a-z-]+\.ts)$/);
  }
});

it('loads the trusted release CLI under plain Node before any install or build', async () => {
  const root = await mkdtemp(join(tmpdir(), 'release-imports-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const trusted = join(root, 'trusted');
  // The release workflow checks out these sources together and installs only the release checkout.
  for (const source of [
    'packages/cli/scripts',
    'packages/shared/src/links.ts',
    'packages/test-utils/src/run-custody/windows',
    'scripts/windows-opencode-owner.mjs',
  ]) {
    await cp(new URL(`../../../../${source}`, import.meta.url), join(trusted, source), {
      recursive: true,
    });
  }
  // Importing the entry point loads its static graph without invoking a release.
  const result = execFileSync(
    process.execPath,
    [
      '--experimental-strip-types',
      '--input-type=module',
      '-e',
      "await import('./trusted/packages/cli/scripts/release-cli.ts'); console.log('loaded')",
    ],
    { cwd: root, env: { HOME: root, PATH: '' }, encoding: 'utf8' }
  );
  expect(result.trim()).toBe('loaded');
});

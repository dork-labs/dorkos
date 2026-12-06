import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { runBounded } from '../../backend/subprocess.js';
import { GUEST_OPENCODE_PLUGIN_SEED } from '../opencode-plugin-seed.js';

const CONFIG = '{"example":"preserve this"}';
const python = '/usr/bin/python3';

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'opencode-plugin-seed-')));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'source');
  await mkdir(join(source, 'node_modules'), { recursive: true });
  await writeFile(join(source, 'package.json'), '{"name":"fixture"}');
  await writeFile(join(source, 'package-lock.json'), '{}');
  await writeFile(join(source, 'node_modules', 'example.js'), 'export {};');
  const archive = execFileSync(
    python,
    [
      '-c',
      'import sys, tarfile\nwith tarfile.open(fileobj=sys.stdout.buffer, mode="w|gz") as archive:\n for name in ("package.json", "package-lock.json", "node_modules"): archive.add(name)',
    ],
    {
      cwd: source,
    }
  );
  const directory = join(root, 'opencode');
  await mkdir(directory);
  await writeFile(join(directory, 'opencode.json'), CONFIG);
  const digest = createHash('sha256').update(archive).digest('hex');
  return {
    root,
    directory,
    run: (expected = digest, move = '/usr/bin/mv') =>
      runBounded(
        python,
        ['-c', GUEST_OPENCODE_PLUGIN_SEED, directory, expected, String(archive.length), move],
        { env: {}, input: archive, timeoutMs: 5000 }
      ),
  };
}

it.skipIf(process.platform !== 'linux')(
  'seeds only once and preserves existing config files',
  async () => {
    const { directory, run } = await fixture();
    await expect(run()).resolves.toMatchObject({ exitCode: 0, stdout: 'seeded\n' });
    expect(await readFile(join(directory, 'node_modules', 'example.js'), 'utf8')).toBe(
      'export {};'
    );
    expect(await readFile(join(directory, 'opencode.json'), 'utf8')).toBe(CONFIG);
    await expect(run()).resolves.toMatchObject({ exitCode: 0, stdout: 'preserved\n' });
  }
);

it.skipIf(process.platform !== 'linux')(
  'preserves partial installs and refuses a different digest',
  async () => {
    const { directory, run } = await fixture();
    await expect(run('0'.repeat(64))).resolves.toMatchObject({ exitCode: 1, stdout: '' });
    expect(await readdir(directory)).toEqual(['opencode.json']);
    await writeFile(join(directory, 'package.json'), '{"name":"existing"}');
    await expect(run()).resolves.toMatchObject({ exitCode: 0, stdout: 'preserved\n' });
    expect((await readdir(directory)).sort()).toEqual(['opencode.json', 'package.json']);
    expect(await readFile(join(directory, 'package.json'), 'utf8')).toBe('{"name":"existing"}');
    expect(await readFile(join(directory, 'opencode.json'), 'utf8')).toBe(CONFIG);
  }
);

it.skipIf(process.platform !== 'linux')(
  'resumes an interrupted install without replacing a file',
  async () => {
    const { root, directory, run } = await fixture();
    const interrupted = join(root, 'fixture-interrupted-move');
    await writeFile(
      interrupted,
      '#!/bin/sh\ncase "$4" in */package-lock.json) exit 41 ;; esac\nexec /usr/bin/mv "$@"\n',
      { mode: 0o700 }
    );

    await expect(run(undefined, interrupted)).resolves.toMatchObject({ exitCode: 1, stdout: '' });
    expect((await readdir(directory)).sort()).toEqual(['opencode.json', 'package.json']);
    await expect(run()).resolves.toMatchObject({ exitCode: 0, stdout: 'seeded\n' });
    expect(await readFile(join(directory, 'node_modules', 'example.js'), 'utf8')).toBe(
      'export {};'
    );
    expect(await readFile(join(directory, 'opencode.json'), 'utf8')).toBe(CONFIG);
    await expect(run()).resolves.toMatchObject({ exitCode: 0, stdout: 'preserved\n' });
  }
);

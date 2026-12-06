import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { ServerBootCleanupError } from '../../eval-server.js';
import { withWindowsEvalArtifactHome } from '../windows-eval-artifact-home.js';

it('gives concurrent evals distinct homes and removes only after their own confirmed join', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'eval-artifact-test-')));
  try {
    const dorkHome = join(root, '.dork');
    await mkdir(dorkHome);
    const ordinary = join(dorkHome, 'runtime-child-bundles');
    await mkdir(ordinary);
    await writeFile(join(ordinary, 'preserve'), 'ordinary server');
    const homes: string[] = [];
    const joins: (() => void)[] = [];
    let stops = 0;
    const boot = async (home: string) => {
      expect(dirname(home)).toBe(dorkHome);
      expect(home).not.toBe(ordinary);
      homes.push(home);
      await writeFile(join(home, 'generated-receipt'), 'synthetic');
      const joined = new Promise<void>((resolve) => joins.push(resolve));
      return {
        baseUrl: 'http://127.0.0.1:1',
        exited: Promise.resolve({ code: 72, signal: null, stderr: '' }),
        kill() {
          stops++;
          return joined;
        },
      };
    };
    const [a, b] = await Promise.all([
      withWindowsEvalArtifactHome(dorkHome, boot),
      withWindowsEvalArtifactHome(dorkHome, boot),
    ]);
    expect(new Set(homes).size).toBe(2);
    const first = a.kill();
    expect(a.kill()).toBe(first);
    expect(await readFile(join(homes[0]!, 'generated-receipt'), 'utf8')).toBe('synthetic');
    joins[0]!();
    await first;
    await expect(readFile(join(homes[0]!, 'generated-receipt'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(await readFile(join(homes[1]!, 'generated-receipt'), 'utf8')).toBe('synthetic');
    joins[1]!();
    await b.kill();
    expect(stops).toBe(2);
    expect(await readFile(join(ordinary, 'preserve'), 'utf8')).toBe('ordinary server');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('retains generated artifacts on uncertain boot or stop, but removes definite prelaunch failure', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'eval-artifact-test-')));
  try {
    let home = '';
    const uncertain = new ServerBootCleanupError('boot', 'unconfirmed native join');
    await expect(
      withWindowsEvalArtifactHome(root, async (p) => {
        home = p;
        await writeFile(join(p, 'receipt'), 'synthetic');
        throw uncertain;
      })
    ).rejects.toBe(uncertain);
    expect(await readFile(join(home, 'receipt'), 'utf8')).toBe('synthetic');
    const stopped = await withWindowsEvalArtifactHome(root, async (p) => {
      home = p;
      await writeFile(join(p, 'receipt'), 'synthetic');
      return {
        baseUrl: 'http://127.0.0.1:1',
        exited: Promise.resolve({ code: null, signal: null, stderr: '' }),
        async kill() {
          throw new Error('join unconfirmed');
        },
      };
    });
    await expect(stopped.kill()).rejects.toThrow('artifacts retained');
    expect(await readFile(join(home, 'receipt'), 'utf8')).toBe('synthetic');
    const before = await readdir(root);
    await expect(
      withWindowsEvalArtifactHome(root, async () => {
        throw new Error('receipt refused before launch');
      })
    ).rejects.toThrow('receipt refused');
    expect(await readdir(root)).toEqual(before);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('refuses to remove a replacement artifact home after confirmed child cleanup', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'eval-artifact-test-')));
  try {
    let home = '';
    const server = await withWindowsEvalArtifactHome(root, async (p) => {
      home = p;
      return {
        baseUrl: 'http://127.0.0.1:1',
        exited: Promise.resolve({ code: 72, signal: null, stderr: '' }),
        async kill() {},
      };
    });
    await rename(home, home + '.original');
    await mkdir(home);
    await writeFile(join(home, 'replacement'), 'keep');
    await expect(server.kill()).rejects.toThrow('home changed');
    expect(await readFile(join(home, 'replacement'), 'utf8')).toBe('keep');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

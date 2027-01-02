/**
 * The two things Windows does to a file swap (DOR-5802), staged on any platform:
 * a rename refused because a reader has the target open, and a target that is
 * missing for a moment while a rename lands.
 *
 * The gap is too rare to wait for (50 in about 600,000 real swaps), so it is
 * made by hand: the target gone, the writer's temp beside it, then the rename.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeFileAtomic } from '../atomic-write.js';
import {
  accessThroughSwap,
  readFileThroughSwap,
  readFileThroughSwapSync,
  renameOverSync,
  SWAP_WAIT_LIMIT_MS,
  WINDOWS_RENAME_RETRY_DELAYS_MS,
} from '../file-swap.js';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, rename: vi.fn(actual.rename) };
});

const realPlatform = process.platform;
let dir = '';
let target = '';

/** Make this process look like it runs on `platform`. */
function pretend(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
}

/** The error Node gives for a rename over a file somebody has open. */
function refused(code = 'EPERM'): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: rename refused`), { code, syscall: 'rename' });
}

/** Leave a temp for `target` on disk, as the writer with this pid would. */
function leaveTemp(pid: number, suffix = '.tmp'): string {
  const temp = join(dir, `.settings.json.${pid}.0123-abcd${suffix}`);
  writeFileSync(temp, 'new');
  return temp;
}

beforeEach(() => {
  pretend('win32');
  dir = mkdtempSync(join(tmpdir(), 'file-swap-'));
  target = join(dir, 'settings.json');
});

afterEach(() => {
  pretend(realPlatform);
  vi.restoreAllMocks();
  vi.mocked(renameSync).mockClear();
  vi.mocked(rename).mockClear();
  rmSync(dir, { recursive: true, force: true });
});

describe('a rename refused because the target is open', () => {
  it('saves once the reader lets go', async () => {
    writeFileSync(target, 'old');
    for (let i = 0; i < 7; i++) vi.mocked(rename).mockRejectedValueOnce(refused());

    await writeFileAtomic(target, 'new');

    expect(readFileSync(target, 'utf-8')).toBe('new');
    expect(readdirSync(dir)).toEqual(['settings.json']);
  });

  it('gives up in the end, keeping the old file and removing only its temp', async () => {
    writeFileSync(target, 'old');
    const tries = WINDOWS_RENAME_RETRY_DELAYS_MS.length + 1;
    for (let i = 0; i < tries; i++) vi.mocked(rename).mockRejectedValueOnce(refused());

    await expect(writeFileAtomic(target, 'new')).rejects.toThrow(/EPERM/);

    expect(rename).toHaveBeenCalledTimes(tries);
    expect(readFileSync(target, 'utf-8')).toBe('old');
    expect(readdirSync(dir)).toEqual(['settings.json']);
  });

  it('stops in the end for a synchronous writer too', () => {
    writeFileSync(target, 'old');
    const temp = leaveTemp(process.pid);
    const wait = vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out');
    vi.mocked(renameSync).mockImplementation(() => {
      throw refused();
    });
    try {
      expect(() => renameOverSync(temp, target)).toThrow(/EPERM/);
    } finally {
      vi.mocked(renameSync).mockReset();
    }

    expect(wait).toHaveBeenCalledTimes(WINDOWS_RENAME_RETRY_DELAYS_MS.length);
    expect(readFileSync(target, 'utf-8')).toBe('old');
  });

  it('retries for a synchronous writer too', () => {
    writeFileSync(target, 'old');
    const temp = leaveTemp(process.pid);
    vi.mocked(renameSync).mockImplementationOnce(() => {
      throw refused();
    });

    renameOverSync(temp, target);

    expect(readFileSync(target, 'utf-8')).toBe('new');
  });

  it.each([
    ['another error on Windows', 'win32', 'EACCES'],
    ['the same error elsewhere', 'linux', 'EPERM'],
  ] as const)('does not retry %s', async (_name, platform, code) => {
    pretend(platform);
    vi.mocked(rename).mockRejectedValueOnce(refused(code));

    await expect(writeFileAtomic(target, 'new')).rejects.toThrow(code);

    expect(rename).toHaveBeenCalledTimes(1);
  });
});

describe('reading a file while a swap lands', () => {
  it.each(['.tmp', '.dorkos-tmp'])(
    'finds the new file where a plain read finds none (%s)',
    async (suffix) => {
      const temp = leaveTemp(process.pid, suffix);
      expect(() => readFileSync(target, 'utf-8')).toThrow(/ENOENT/);

      const read = readFileThroughSwap(target);
      setTimeout(() => renameSync(temp, target), 100);

      await expect(read).resolves.toBe('new');
    }
  );

  it('does the same for a synchronous reader', async () => {
    // The rename has to come from another process: this thread is the one waiting.
    const program =
      `const fs = require('node:fs');` +
      `const temp = process.env.TARGET.replace('settings.json', '.settings.json.' + process.pid + '.0a.tmp');` +
      `fs.writeFileSync(temp, 'new');` +
      `setTimeout(() => fs.renameSync(temp, process.env.TARGET), 300);`;
    const child = spawn(process.execPath, ['-e', program], {
      env: { ...process.env, TARGET: target },
    });
    const exited = new Promise((resolve) => child.on('close', resolve));
    await vi.waitFor(() => expect(readdirSync(dir)).toHaveLength(1), 10_000);

    expect(readFileThroughSwapSync(target)).toBe('new');
    await exited;
  });

  it('stops waiting at the limit when the swap never lands', async () => {
    leaveTemp(process.pid);
    vi.spyOn(performance, 'now')
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(1)
      .mockReturnValue(SWAP_WAIT_LIMIT_MS);

    await expect(readFileThroughSwap(target)).rejects.toThrow(/ENOENT/);
  });
});

describe('a file that really is missing is reported at once', () => {
  /** Both readers report it, and neither waits. */
  async function expectMissingAtOnce(): Promise<void> {
    const wait = vi.spyOn(Atomics, 'wait');
    const timer = vi.spyOn(globalThis, 'setTimeout');
    await expect(readFileThroughSwap(target)).rejects.toThrow(/ENOENT/);
    await expect(accessThroughSwap(target)).rejects.toThrow(/ENOENT/);
    expect(() => readFileThroughSwapSync(target)).toThrow(/ENOENT/);
    expect({ sync: wait.mock.calls.length, async: timer.mock.calls.length }).toEqual({
      sync: 0,
      async: 0,
    });
  }

  it('with nothing beside it', expectMissingAtOnce);

  it('with no folder either', async () => {
    target = join(dir, 'nowhere', 'settings.json');
    await expectMissingAtOnce();
  });

  it('beside a temp whose writer was killed', async () => {
    const gone = spawnSync(process.execPath, ['-e', '']);
    leaveTemp(gone.pid);
    await expectMissingAtOnce();
  });

  it('beside an old temp whose pid is in use again', async () => {
    const temp = leaveTemp(process.pid);
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(temp, old, old);
    await expectMissingAtOnce();
  });

  it('beside a temp dated far in the future', async () => {
    const temp = leaveTemp(process.pid);
    const ahead = new Date(Date.now() + 10 * 60_000);
    utimesSync(temp, ahead, ahead);
    await expectMissingAtOnce();
  });

  it("beside another file's temp", async () => {
    writeFileSync(join(dir, `.settings.json.bak.${process.pid}.0a.tmp`), 'other');
    await expectMissingAtOnce();
  });

  it('on macOS and Linux, whatever is beside it', async () => {
    pretend('linux');
    leaveTemp(process.pid);
    await expectMissingAtOnce();
  });
});

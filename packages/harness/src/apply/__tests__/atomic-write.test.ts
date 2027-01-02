/**
 * `writeFileAtomic` — measured against a real reader, not argued about (AP-10).
 *
 * The claim is that nobody can ever observe one of the engine's generated files
 * half-written. That is a claim about two processes, so one process cannot test
 * it: inside one Node process the write and the read are the same thread and the
 * window does not exist. This suite therefore spawns a real child that polls the
 * target in a tight loop while the parent rewrites it at least two hundred
 * times, and fails if the child ever saw anything but a complete version. The
 * writer does not stop until the reader has sampled both versions more than two
 * hundred times, so host load cannot turn the coverage floor into scheduler
 * roulette.
 *
 * The two versions are deliberately different lengths AND different bytes
 * (`A…A` vs `B…B`), so a sample is checked by length, first byte and last byte
 * together — a truncated `B` is `(k, 'B', 'B')` with `k` short, which no complete
 * version matches, and the truncate-to-zero a plain `writeFileSync` starts with
 * is `(0, '', '')`.
 *
 * Every sample is a PLAIN read, on every platform. The one exception is a plain
 * read on Windows that finds no file, which a rename there can cause (DOR-5802):
 * the child reads again through `@dorkos/shared/file-swap`, and that read must
 * find a whole version.
 *
 * **The seeded red.** Swapping `writeFileAtomic`'s body for a bare
 * `writeFileSync(target, content)` and re-running failed on the first attempt:
 * of ~1,400 samples the child caught 66 bad reads in 14 distinct shapes — 15 of
 * an EMPTY file (the truncate a plain write starts with), ten lengths of a write
 * caught in progress, and three whose head and tail came from DIFFERENT versions.
 * A real red, not a theoretical one. Nothing here is skipped when the machine
 * is busy: the child reports how many samples it took, and the parent keeps
 * rewriting until the reader proves the sample floor rather than accepting a
 * run that barely sampled.
 *
 * @vitest-environment node
 */
import { afterEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileThroughSwap } from '@dorkos/shared/file-swap';
import { ATOMIC_TMP_SUFFIX, writeFileAtomic } from '../atomic-write.js';
import { expectOnlyShortLocks, type FailedReads } from './reader-locks.fixtures.js';

/** The minimum number of times the parent rewrites the target while the child watches. */
const ROUNDS = 200;

/**
 * How large each version is.
 *
 * Big enough that a single non-atomic write is not one uninterruptible burst on
 * any filesystem this runs on. The truncate a plain `writeFileSync` performs
 * first is observable at any size; the size is what also makes a mid-write
 * PREFIX observable, so the seeded red catches both failure shapes.
 */
const CONTENT_BYTES = 256 * 1024;

/** The fewest samples a run must take for its verdict to mean anything. */
const MIN_SAMPLES = 200;

/**
 * What the child runs: announce readiness, then poll the target until the parent
 * drops the stop file, recording every distinct `<length>:<first>:<last>` it
 * sees. Plain CommonJS through `node -e`, so it needs no TypeScript loader and
 * starts in milliseconds. Every parameter arrives through the environment, so
 * nothing is interpolated into the program text.
 */
const READER_SOURCE = `
const fs = require('node:fs');
const { readFileThroughSwapSync } = require(process.env.SWAP_READER_PATH);
const target = process.env.TARGET_PATH;
const seen = new Map();
let samples = 0;
const failedReads = { codes: {}, longestMs: 0 };
let failingSince;
function note(buf) {
  const key = buf.length + ':' + String.fromCharCode(buf[0]) + ':' + String.fromCharCode(buf[buf.length - 1]);
  seen.set(key, (seen.get(key) || 0) + 1);
  samples++;
  failingSince = undefined;
}
function sample() {
  try {
    return note(fs.readFileSync(target));
  } catch (error) {
    if (process.platform !== 'win32' || error.code !== 'ENOENT') throw error;
  }
  note(Buffer.from(readFileThroughSwapSync(target)));
}
fs.writeFileSync(process.env.READY_PATH, 'ready');
const deadline = Date.now() + 60000;
const sleeper = new Int32Array(new SharedArrayBuffer(4));
while (!fs.existsSync(process.env.START_PATH)) {
  if (Date.now() > deadline) throw new Error('the writer never started');
  Atomics.wait(sleeper, 0, 0, 1);
}
Atomics.wait(sleeper, 0, 0, Number(process.env.START_DELAY_MS));
for (;;) {
  // The stop file is checked in batches so the poll loop stays tight: one
  // extra syscall per read would halve the sampling rate.
  for (let i = 0; i < 64; i++) {
    try {
      sample();
    } catch (error) {
      const code = error.code || String(error);
      failedReads.codes[code] = (failedReads.codes[code] || 0) + 1;
      failingSince ??= Date.now();
      failedReads.longestMs = Math.max(failedReads.longestMs, Date.now() - failingSince);
    }
  }
  if (
    samples > Number(process.env.MIN_SAMPLES) &&
    seen.size >= 2 &&
    !fs.existsSync(process.env.SAMPLED_PATH)
  ) {
    fs.writeFileSync(process.env.SAMPLED_PATH, 'sampled');
  }
  if (fs.existsSync(process.env.STOP_PATH) || Date.now() > deadline) break;
}
fs.writeFileSync(process.env.OUT_PATH, JSON.stringify({ samples, failedReads, seen: [...seen] }));
`;

/** What the child reports back. */
interface ReaderReport {
  /** How many reads succeeded. */
  samples: number;
  /** The reads that threw. */
  failedReads: FailedReads;
  /** Every `<length>:<first>:<last>` observed, with how many times. */
  seen: [string, number][];
}

/** Run writes while owning the reader process, settling it before surfacing a write failure. */
async function writeWhileReaderRuns(
  ready: Promise<void>,
  write: () => void | Promise<void>,
  stop: () => void,
  exited: Promise<number>
): Promise<number> {
  let writeError: unknown;
  try {
    await ready;
    await write();
  } catch (error) {
    writeError = error;
  } finally {
    stop();
  }

  const exitCode = await exited;
  if (writeError) throw writeError;
  return exitCode;
}

const temps: string[] = [];

/** A fresh temp directory, realpath-resolved (macOS `/var` is a link to `/private/var`). */
function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** One complete version of the file, and the sample key a reader must see for it. */
function version(letter: 'A' | 'B', bytes: number): { content: string; key: string } {
  const content = letter.repeat(bytes);
  return { content, key: `${bytes}:${letter}:${letter}` };
}

/** Resolve once the child has written its ready file, or fail loudly. */
async function waitForReady(readyPath: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!existsSync(readyPath)) {
    if (Date.now() > deadline) throw new Error('the reader never became ready');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe('writeFileAtomic — what a concurrent reader can see', () => {
  it('AP-10: settles its owned reader before surfacing a write failure', async () => {
    let finishReader!: (code: number) => void;
    let signalStopped!: () => void;
    let settled = false;
    const readerStopped = new Promise<void>((resolve) => {
      signalStopped = resolve;
    });
    const readerExited = new Promise<number>((resolve) => {
      finishReader = (code) => {
        settled = true;
        resolve(code);
      };
    });
    const writeFailure = new Error('measured write failure');

    const result = writeWhileReaderRuns(
      Promise.resolve(),
      () => {
        throw writeFailure;
      },
      signalStopped,
      readerExited
    );
    let resultSettled = false;
    void result
      .finally(() => {
        resultSettled = true;
      })
      .catch(() => undefined);
    await readerStopped;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    expect(resultSettled).toBe(false);
    finishReader(0);

    await expect(result).rejects.toBe(writeFailure);
    expect(settled).toBe(true);
  });

  it('AP-10: never lets a reader observe an empty or half-written file', async () => {
    const dir = makeTempDir('atomic-reader-');
    const target = join(dir, 'hooks.json');
    const readyPath = join(dir, 'ready');
    const startPath = join(dir, 'start');
    const sampledPath = join(dir, 'sampled');
    const stopPath = join(dir, 'stop');
    const outPath = join(dir, 'report.json');

    const a = version('A', CONTENT_BYTES);
    const b = version('B', CONTENT_BYTES + 4096);
    // The file exists before the reader starts, so "not there at all" can only
    // mean a gap this write opened.
    writeFileSync(target, a.content);

    const child = spawn(process.execPath, ['-e', READER_SOURCE], {
      env: {
        ...process.env,
        TARGET_PATH: target,
        SWAP_READER_PATH: createRequire(import.meta.url).resolve('@dorkos/shared/file-swap'),
        READY_PATH: readyPath,
        START_PATH: startPath,
        SAMPLED_PATH: sampledPath,
        STOP_PATH: stopPath,
        OUT_PATH: outPath,
        MIN_SAMPLES: String(MIN_SAMPLES),
        // Reproduce the scheduler gap that let the old fixed-round writer stop
        // before a loaded reader got its third 64-read batch.
        START_DELAY_MS: '500',
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const exited = new Promise<number>((resolve, reject) => {
      child.on('error', reject);
      child.on('close', (code) => resolve(code ?? -1));
    });

    const exitCode = await writeWhileReaderRuns(
      waitForReady(readyPath),
      async () => {
        writeFileSync(startPath, 'start');
        const deadline = Date.now() + 20_000;
        let round = 0;
        while (round < ROUNDS || !existsSync(sampledPath)) {
          for (let batch = 0; batch < 16; batch++, round++) {
            writeFileAtomic(target, round % 2 === 0 ? b.content : a.content);
          }
          if (Date.now() > deadline) {
            throw new Error('the reader did not sample both versions enough times');
          }
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      },
      () => writeFileSync(stopPath, 'stop'),
      exited
    );

    expect(exitCode, stderr).toBe(0);
    const report = JSON.parse(readFileSync(outPath, 'utf8')) as ReaderReport;

    // A run that barely sampled proves nothing, so it fails rather than passing.
    expect(report.samples).toBeGreaterThan(MIN_SAMPLES);
    // No reader is left without a file either. Windows may lock it for a moment.
    expectOnlyShortLocks(report.failedReads);

    const badReads = report.seen.filter(([key]) => key !== a.key && key !== b.key);
    expect(
      badReads,
      `A reader polling during ${ROUNDS} rewrites saw ${badReads.length} shape(s) that are ` +
        `neither complete version (${a.key} / ${b.key}). Each entry is ` +
        `"<length>:<first byte>:<last byte>" and how often it was seen — a length of 0 is the ` +
        `truncate a non-atomic write starts with, a short length is a write caught in progress.`
    ).toEqual([]);
    // …and it really did watch both versions go by, so the clean result is not
    // a reader that slept through every write.
    expect(report.seen.map(([key]) => key).sort()).toEqual([a.key, b.key].sort());
  }, 90_000);
});

/**
 * The Windows gap, made by hand because it is too rare to wait for: 50 in about
 * 600,000 real swaps (DOR-5802). The target is gone, the writer's temp is beside
 * it, and the rename lands a moment later. On macOS and Linux the gap does not
 * exist and the reader does not wait, so only the Windows job can run this.
 */
describe.runIf(process.platform === 'win32')('a swap on Windows', () => {
  it('AP-10: finds the new file where a plain read finds none', async () => {
    const dir = makeTempDir('atomic-gap-');
    const target = join(dir, 'hooks.json');
    const temp = join(dir, `.hooks.json.${process.pid}.0123456789ab${ATOMIC_TMP_SUFFIX}`);
    writeFileSync(temp, 'new');
    expect(() => readFileSync(target, 'utf8')).toThrow(/ENOENT/);

    const read = readFileThroughSwap(target);
    setTimeout(() => renameSync(temp, target), 100);

    await expect(read).resolves.toBe('new');
  });

  it('AP-10: lands the write once a reader that holds the file lets go', async () => {
    const dir = makeTempDir('atomic-held-');
    const target = join(dir, 'hooks.json');
    writeFileSync(target, 'old');
    // Another process holds it: this thread is the one that waits.
    const holder = spawn(process.execPath, [
      '-e',
      `const fs = require('node:fs'); const fd = fs.openSync(process.argv[1], 'r');` +
        `fs.writeFileSync(process.argv[2], ''); setTimeout(() => fs.closeSync(fd), 300);`,
      target,
      join(dir, 'held'),
    ]);
    const exited = new Promise((resolve) => holder.on('close', resolve));
    await waitForReady(join(dir, 'held'));
    // The premise: while it is held, a bare rename is refused.
    writeFileSync(join(dir, 'bare'), 'bare');
    expect(() => renameSync(join(dir, 'bare'), target)).toThrow(/EPERM/);

    writeFileAtomic(target, 'new');

    expect(readFileSync(target, 'utf8')).toBe('new');
    await exited;
  });
});

describe('writeFileAtomic — the write itself', () => {
  it('AP-10: creates the parent directory and leaves no temp file behind', () => {
    const dir = makeTempDir('atomic-basic-');
    const target = join(dir, 'a', 'b', 'hooks.json');

    writeFileAtomic(target, 'hello\n');

    expect(readFileSync(target, 'utf8')).toBe('hello\n');
    expect(readdirSync(join(dir, 'a', 'b'))).toEqual(['hooks.json']);
  });

  it('AP-10: replaces the file in place, keeping the permissions the platform exposes', () => {
    const dir = makeTempDir('atomic-mode-');
    const target = join(dir, 'settings.local.json');
    writeFileSync(target, 'old\n');
    chmodSync(target, 0o600);

    const beforeMode = statSync(target).mode & 0o777;
    writeFileAtomic(target, 'new\n');

    expect(readFileSync(target, 'utf8')).toBe('new\n');
    const afterMode = statSync(target).mode & 0o777;
    if (process.platform === 'win32') {
      // Windows exposes only the writable bit through chmod/stat. It reports
      // the unsupported read/execute bits from the platform default (0o666),
      // so an exact POSIX mask is not a promise this filesystem can make.
      expect(afterMode & 0o200).toBe(beforeMode & 0o200);
    } else {
      expect(afterMode).toBe(0o600);
    }
  });

  it('AP-10: writes THROUGH a live symlink, exactly as a plain write did', () => {
    const dir = makeTempDir('atomic-livelink-');
    const real = join(dir, 'dotfiles', 'settings.json');
    writeFileAtomic(real, 'original\n');
    const link = join(dir, 'settings.local.json');
    symlinkSync(real, link);

    writeFileAtomic(link, 'through\n');

    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(real, 'utf8')).toBe('through\n');
    // …and the temp file went beside the REAL file, so the rename stayed on one
    // filesystem rather than crossing whatever the link pointed at.
    expect(readdirSync(join(dir, 'dotfiles'))).toEqual(['settings.json']);
  });

  it('AP-10, AP-05: replaces a DEAD symlink instead of creating a file wherever it pointed', () => {
    const dir = makeTempDir('atomic-deadlink-');
    const target = join(dir, '.codex', 'hooks.json');
    mkdirSync(join(dir, '.codex'), { recursive: true });
    symlinkSync(join(dir, 'nowhere.json'), target);

    writeFileAtomic(target, '{}\n');

    expect(lstatSync(target).isSymbolicLink()).toBe(false);
    expect(readFileSync(target, 'utf8')).toBe('{}\n');
    expect(existsSync(join(dir, 'nowhere.json'))).toBe(false);
  });

  it('AP-10, AP-11: cleans its temp file up when the write cannot land, and rethrows', () => {
    const dir = makeTempDir('atomic-fail-');
    const target = join(dir, 'occupied');
    mkdirSync(target); // a directory where a file belongs: the rename cannot land

    expect(() => writeFileAtomic(target, 'nope\n')).toThrow();

    // The failure left nothing behind — no half-file, and no temp file to be
    // mistaken later for somebody's own content in a projection directory.
    expect(readdirSync(dir).filter((e) => e.endsWith(ATOMIC_TMP_SUFFIX))).toEqual([]);
    expect(readdirSync(dir)).toEqual(['occupied']);
  });
});

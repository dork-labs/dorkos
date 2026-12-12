import { execFile, execFileSync } from 'child_process';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { parseArgs, promisify } from 'util';
import { relaxAdhocLibraryValidation } from '../smoke-codesign';
import {
  changedRows,
  judgeBackupWindow,
  frameHash,
  parseLogDuration,
  stillGaps,
  type Sample,
} from './measure';
import {
  createFakeLoginShell,
  findPackagedApp,
  launchApp,
  listeningEndpoints,
  probeHealth,
  processTree,
  quitApp,
  type LaunchedApp,
} from '../smoke-packaged';

/**
 * Times the "Updating your data" window live during a real backup (DOR-5688).
 *
 * The packaged app starts on a data folder an older release left
 * (`seed.ts` beside this made it, full of made-up data), so the server
 * takes the pre-migration backup on its main thread while the window shows.
 * Meanwhile this script captures the screen about four times a second and
 * hashes each frame below the menu bar. The window's clock ticks every second,
 * so on a healthy window the frames change at least that often. It fails when
 * the backup was too short to count, or when the screen went more than 5 s with
 * no visible change during it ({@link judgeBackupWindow}).
 *
 * Screen captures, not the page's DOM: the app refuses every debugging switch
 * (`src/main/launch-switches/`), and pixels are what a person sees. The
 * backup's length comes from the server's own log line (`[DB] backup done (…)`),
 * measured on the thread that is blocked, so a late pipe cannot stretch it.
 *
 * CI only, after `smoke-packaged.ts` in `desktop-smoke.yml`. Never run it on a
 * Mac someone works on: it launches the packaged app.
 *
 * ```bash
 * tsx scripts/smoke-data-update/run.ts --home <the seeded home>
 * ```
 */

const DESKTOP_PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Saved frames and `result.json`, uploaded as the `data-update-proof` artifact. */
const PROOF_DIR = path.join(DESKTOP_PKG, 'data-update-proof');

/**
 * How long the backup may take to finish, from launch. This and the next fit
 * the step's `timeout-minutes` with room to print the app's output on a failure.
 */
const BACKUP_BUDGET_MS = 8 * 60_000;

/** How long the rest of the update and the boot may take, after the backup. */
const READY_BUDGET_MS = 8 * 60_000;

/** How often the app's output is read for the backup's end. */
const LOG_POLL_MS = 100;

/** Gap between screen captures; the capture itself takes most of a sample. */
const SAMPLE_PAUSE_MS = 50;

/** Keep one frame this often, as proof of what the screen showed. */
const KEEP_FRAME_EVERY_MS = 8_000;

const run = promisify(execFile);

/** Sleep for `ms` milliseconds. */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Screen sampling, running until {@link Sampler.stop}. */
interface Sampler {
  /** Every sample so far, in time order. */
  samples: Sample[];
  /** Stop, and wait for the capture in flight. */
  stop(): Promise<void>;
}

/**
 * Capture the screen in a loop, hashing each frame and keeping one every
 * {@link KEEP_FRAME_EVERY_MS} as a BMP in `dir`.
 *
 * @param scratch - Where the working capture goes.
 */
function startSampler(scratch: string): Sampler {
  const samples: Sample[] = [];
  const file = path.join(scratch, 'frame.bmp');
  let stopped = false;
  let failure: unknown = null;
  let lastKept = 0;
  let previous: Buffer | null = null;
  const loop = (async () => {
    try {
      while (!stopped) {
        const before = Date.now();
        await run('screencapture', ['-x', '-t', 'bmp', file]);
        const after = Date.now();
        const at = Math.round((before + after) / 2);
        const frame = readFileSync(file);
        const hash = frameHash(frame);
        const last = samples.at(-1);
        const rows = previous && last && last.hash !== hash ? changedRows(previous, frame) : null;
        samples.push({ at, hash, rows });
        previous = frame;
        if (at - lastKept >= KEEP_FRAME_EVERY_MS) {
          lastKept = at;
          copyFileSync(file, path.join(PROOF_DIR, `frame-${at}.bmp`));
        }
        await delay(SAMPLE_PAUSE_MS);
      }
    } catch (err) {
      // Kept for stop(): a rejection nobody awaits yet would end the process
      // with the app still running.
      failure = err;
    }
  })();
  return {
    samples,
    stop: async () => {
      stopped = true;
      await loop;
      if (failure) throw new Error(`Screen sampling failed: ${String(failure)}`);
    },
  };
}

/** The backup's end as this script saw it, and its length as the server measured it. */
interface BackupSeen {
  /** Epoch ms the `backup started` line reached this process, if it did. */
  startedAt: number | null;
  /** Epoch ms the `backup done` line reached this process. */
  doneAt: number;
  /** The server's own measure of the backup. */
  backupMs: number;
}

/**
 * Wait for the server's `[DB] backup done (…)` line.
 *
 * @param app - The launched app.
 * @throws If the app exits, the update fails, or the budget runs out first.
 */
async function waitForBackupDone(app: LaunchedApp): Promise<BackupSeen> {
  const deadline = Date.now() + BACKUP_BUDGET_MS;
  let read = 0;
  let startedAt: number | null = null;
  while (Date.now() < deadline) {
    for (; read < app.output.length; read++) {
      const line = app.output[read]!;
      if (line.includes('Data update failed')) throw new Error(`The data update failed: ${line}`);
      if (line.includes('[DB] backup started')) startedAt ??= Date.now();
      const done = /\[DB\] backup done \(([^)]+)\)/.exec(line);
      if (!done) continue;
      const backupMs = parseLogDuration(done[1]!);
      if (backupMs === null) throw new Error(`Could not read the backup's length: ${line}`);
      return { startedAt, doneAt: Date.now(), backupMs };
    }
    if (app.exited)
      throw new Error(`The app exited (code ${app.exitCode}) before the backup ended.`);
    await delay(LOG_POLL_MS);
  }
  throw new Error(`No "[DB] backup done" line within ${BACKUP_BUDGET_MS / 60_000} min.`);
}

/**
 * Wait for the server to answer `/api/health` after the update.
 *
 * @param app - The launched app.
 * @throws If the app exits first or the budget runs out.
 */
async function waitForReady(app: LaunchedApp): Promise<void> {
  const deadline = Date.now() + READY_BUDGET_MS;
  while (Date.now() < deadline) {
    if (app.exited) throw new Error(`The app exited (code ${app.exitCode}) after the backup.`);
    for (const endpoint of listeningEndpoints(processTree(app.pid))) {
      if (await probeHealth(endpoint)) return;
    }
    await delay(1_000);
  }
  throw new Error(
    `The server did not answer within ${READY_BUDGET_MS / 60_000} min of the backup.`
  );
}

/**
 * The backup copy the server wrote, named for the first pending migration.
 *
 * @param home - The seeded home.
 * @param firstPending - The first migration the base release did not have.
 */
function findPreMigrationCopy(home: string, firstPending: string): string | null {
  const dir = path.join(home, '.dork', 'backups');
  if (!existsSync(dir)) return null;
  const name = readdirSync(dir).find((file) => file.endsWith(`-pre-${firstPending}.db`));
  return name ? path.join(dir, name) : null;
}

/** Turn the kept BMP frames into PNGs, which the artifact viewer can show. */
function convertKeptFrames(): void {
  for (const file of readdirSync(PROOF_DIR).filter((name) => name.endsWith('.bmp'))) {
    const bmp = path.join(PROOF_DIR, file);
    execFileSync('sips', ['-s', 'format', 'png', bmp, '--out', bmp.replace(/\.bmp$/, '.png')], {
      stdio: 'ignore',
    });
    rmSync(bmp);
  }
}

/** Run the proof. */
async function main(): Promise<void> {
  const { values } = parseArgs({ options: { home: { type: 'string' } } });
  const home = values.home;
  if (!home || !existsSync(path.join(home, '.dork', 'dork.db'))) {
    throw new Error('Usage: smoke-data-update/run.ts --home <dir seeded by seed.ts>');
  }
  const seed = JSON.parse(readFileSync(`${home}.seed.json`, 'utf-8')) as {
    pending: string[];
    bytes: number;
  };
  rmSync(PROOF_DIR, { recursive: true, force: true });
  mkdirSync(PROOF_DIR, { recursive: true });

  const appPath = findPackagedApp();
  execFileSync('xattr', ['-cr', appPath]);
  relaxAdhocLibraryValidation(appPath);
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'dorkos-data-update-'));
  const loginShell = createFakeLoginShell(scratch);

  console.log(
    `[1/4] Seeded home ${home}: ${(seed.bytes / 1024 ** 3).toFixed(2)} GB, pending ` +
      `${seed.pending.join(', ')}`
  );
  const sampler = startSampler(scratch);
  const app = launchApp(appPath, home, loginShell);
  console.log(`[2/4] Launched (pid ${app.pid}); sampling the screen.`);

  try {
    const { startedAt, doneAt, backupMs } = await waitForBackupDone(app);
    await sampler.stop();
    // The earlier of two starts, so a late pipe or a rounded duration can only
    // make the check stricter: the `started` line as it arrived, and the end
    // less the server's measure less its rounding (whole seconds past a minute).
    const rounding = backupMs >= 60_000 ? 1_000 : 100;
    const start = Math.min(startedAt ?? Infinity, doneAt - backupMs - rounding);
    const report = stillGaps(sampler.samples, start, doneAt);
    const failures = judgeBackupWindow(backupMs, report);
    console.log(
      `[3/4] Backup ${(backupMs / 1000).toFixed(1)} s; longest gap with no visible change ` +
        `${(report.longestGapMs / 1000).toFixed(1)} s; ${report.samples} samples, ` +
        `${report.changes} changes, ${report.stills} still pairs, widest sample interval ` +
        `${(report.widestSampleIntervalMs / 1000).toFixed(1)} s; changes fell in screen rows ` +
        `${report.changedRowBand?.join('-') ?? 'none'}.`
    );

    await waitForReady(app);
    const copy = findPreMigrationCopy(home, seed.pending[0]!);
    if (!copy) failures.push(`No pre-migration backup copy for ${seed.pending[0]} in the home.`);
    await quitApp(app);
    if (app.exitCode !== 0 || app.exitSignal !== null) {
      failures.push(`The app did not quit cleanly (code ${app.exitCode}, ${app.exitSignal}).`);
    }

    const result = {
      backupSeconds: Number((backupMs / 1000).toFixed(1)),
      longestGapSeconds: Number((report.longestGapMs / 1000).toFixed(1)),
      ...report,
      seededBytes: seed.bytes,
      pending: seed.pending,
      backupCopy: copy ? path.basename(copy) : null,
      failures,
    };
    writeFileSync(path.join(PROOF_DIR, 'result.json'), JSON.stringify(result, null, 2));
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `### "Updating your data" during the backup\n\n` +
          `| Backup | Longest gap with no visible change | Samples | Result |\n` +
          `| --- | --- | --- | --- |\n` +
          `| ${result.backupSeconds} s | ${result.longestGapSeconds} s | ${report.samples} | ` +
          `${failures.length === 0 ? 'pass' : 'FAIL'} |\n`
      );
    }
    convertKeptFrames();
    if (failures.length > 0) throw new Error(failures.map((f) => `  ✗ ${f}`).join('\n'));
    rmSync(scratch, { recursive: true, force: true });
    // Several GB the later steps should not have to share the disk with.
    rmSync(home, { recursive: true, force: true });
    rmSync(`${home}.seed.json`, { force: true });
    console.log('[4/4] The window kept moving through the backup. Data update smoke PASSED.');
  } catch (err) {
    await sampler.stop().catch(() => undefined);
    try {
      convertKeptFrames();
    } catch {
      // The frames are proof, not the result: the error below is what matters.
    }
    const tail = app.output.slice(-200);
    console.error(`\n--- app output (last ${tail.length} lines) ---\n${tail.join('\n')}\n---\n`);
    // The whole tree: the server is its own process, and during the backup its
    // only thread is inside one SQLite statement, deaf to its parent going.
    for (const pid of processTree(app.pid).reverse()) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }
    throw err;
  }
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((err: unknown) => {
    console.error(`\n[smoke-data-update] FAILED:\n`);
    console.error(err instanceof Error ? (err.stack ?? err.message) : err);
    process.exit(1);
  });
}

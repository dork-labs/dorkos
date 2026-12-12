/**
 * The pure half of the "Updating your data" timing proof (`run.ts`):
 * reading a screen capture, finding the longest stretch with no visible change,
 * and judging the run against the PM's bar. No process, file or clock here, so
 * the judgement is unit-tested.
 *
 * @module smoke-data-update/measure
 */
import { createHash } from 'crypto';

/** The backup must last at least this long on the runner, or the run proves nothing. */
export const MIN_BACKUP_MS = 30_000;

/** The longest the window may go with no visible change during the backup. */
export const MAX_STILL_GAP_MS = 5_000;

/**
 * The widest gap between two screen samples that still lets the run judge a
 * 5 s bar. Wider, and a still stretch could hide between two samples.
 */
export const MAX_SAMPLE_INTERVAL_MS = 2_000;

/**
 * The share of the screen's height, from the top, left out of every frame: the
 * menu bar, whose clock changes once a minute and would read as the window moving.
 */
export const MENU_BAR_FRACTION = 0.05;

/** One screen sample: when it was taken and a hash of what was on screen. */
export interface Sample {
  /** Epoch ms, the midpoint of the capture. */
  at: number;
  /** Hash of the frame's pixels below the menu bar. */
  hash: string;
  /** Rows (from the top) that differ from the sample before, when any do. */
  rows?: [number, number] | null;
}

/**
 * Hash the pixels of an uncompressed BMP, leaving out the top `skipFraction`
 * of rows. Pixels, not file bytes: two captures of the same screen must hash
 * the same, or every sample reads as a change and the check cannot fail.
 *
 * @param bmp - The file `screencapture -t bmp` wrote.
 * @param skipFraction - The share of rows to leave out from the top.
 * @throws If the file is not an uncompressed BMP.
 */
export function frameHash(bmp: Buffer, skipFraction = MENU_BAR_FRACTION): string {
  if (bmp.length < 54 || bmp.toString('latin1', 0, 2) !== 'BM') {
    throw new Error('The screen capture is not a BMP file.');
  }
  const dataOffset = bmp.readUInt32LE(10);
  const width = bmp.readInt32LE(18);
  const rawHeight = bmp.readInt32LE(22);
  const bitsPerPixel = bmp.readUInt16LE(28);
  const compression = bmp.readUInt32LE(30);
  // 0 is BI_RGB, 3 is BI_BITFIELDS: both store raw pixels.
  if (compression !== 0 && compression !== 3) {
    throw new Error(`The screen capture is a compressed BMP (compression ${compression}).`);
  }
  const height = Math.abs(rawHeight);
  const stride = Math.ceil((width * bitsPerPixel) / 32) * 4;
  const skip = Math.ceil(height * skipFraction);
  if (dataOffset + height * stride > bmp.length) {
    throw new Error('The screen capture is shorter than its header says.');
  }
  // A positive height stores rows bottom-up, so the top rows come last.
  const pixels =
    rawHeight > 0
      ? bmp.subarray(dataOffset, dataOffset + (height - skip) * stride)
      : bmp.subarray(dataOffset + skip * stride, dataOffset + height * stride);
  return createHash('sha1').update(pixels).digest('hex');
}

/**
 * The rows, counted from the top, where two same-sized BMPs differ: so a run
 * can show its changes came from where the window is, not something else on
 * the screen.
 *
 * @param before - The earlier capture.
 * @param after - The later one.
 * @returns `[first, last]` row, or `null` when no row differs or the sizes differ.
 */
export function changedRows(before: Buffer, after: Buffer): [number, number] | null {
  if (before.length !== after.length || before.length < 54) return null;
  const dataOffset = after.readUInt32LE(10);
  const width = after.readInt32LE(18);
  const rawHeight = after.readInt32LE(22);
  const stride = Math.ceil((width * after.readUInt16LE(28)) / 32) * 4;
  const height = Math.abs(rawHeight);
  let first = -1;
  let last = -1;
  for (let stored = 0; stored < height; stored++) {
    const at = dataOffset + stored * stride;
    if (before.compare(after, at, at + stride, at, at + stride) === 0) continue;
    const row = rawHeight > 0 ? height - 1 - stored : stored;
    first = first === -1 ? row : Math.min(first, row);
    last = Math.max(last, row);
  }
  return first === -1 ? null : [first, last];
}

/**
 * Milliseconds from the server's own duration text (`logDuration` in
 * `apps/server/src/startup/boot-watch/migration-phase.ts`): "12.4s", "6m24s", "1h4m".
 *
 * @param text - The text inside `[DB] backup done (…)`.
 * @returns Milliseconds, or `null` when it is none of the three shapes.
 */
export function parseLogDuration(text: string): number | null {
  const seconds = /^(\d+(?:\.\d+)?)s$/.exec(text);
  if (seconds) return Math.round(Number(seconds[1]) * 1000);
  const minutes = /^(\d+)m(\d+)s$/.exec(text);
  if (minutes) return (Number(minutes[1]) * 60 + Number(minutes[2])) * 1000;
  const hours = /^(\d+)h(\d+)m$/.exec(text);
  if (hours) return (Number(hours[1]) * 60 + Number(hours[2])) * 60_000;
  return null;
}

/** What the samples say about one stretch of time. */
export interface StillGapReport {
  /** The longest stretch with no visible change, in ms. */
  longestGapMs: number;
  /** When that stretch began, in ms from the stretch's start. */
  longestGapStartsAtMs: number;
  /** Samples inside the stretch. */
  samples: number;
  /** Samples that differ from the one before. */
  changes: number;
  /** Samples identical to the one before: proof the detector can see stillness. */
  stills: number;
  /** The widest gap between two samples in the stretch, in ms. */
  widestSampleIntervalMs: number;
  /** The rows, from the top, every change in the stretch fell between; `null` with none. */
  changedRowBand: [number, number] | null;
}

/**
 * The longest stretch of `[start, end]` with no visible change.
 *
 * A change is a sample whose hash differs from the sample before it (which may
 * be from before `start`). The stretch runs from `start` to the first change,
 * between changes, and from the last change to `end`, so a window that is not
 * on screen at the start of the backup counts against it.
 *
 * @param samples - Every sample, in time order.
 * @param start - Epoch ms the stretch begins.
 * @param end - Epoch ms it ends.
 */
export function stillGaps(samples: readonly Sample[], start: number, end: number): StillGapReport {
  const changes: number[] = [];
  let inside = 0;
  let stills = 0;
  let widest = 0;
  let band: [number, number] | null = null;
  let previousAt = start;
  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i]!;
    if (sample.at < start || sample.at > end) continue;
    inside += 1;
    widest = Math.max(widest, sample.at - previousAt);
    previousAt = sample.at;
    const before = samples[i - 1];
    if (!before) continue;
    if (before.hash === sample.hash) stills += 1;
    else {
      changes.push(sample.at);
      if (sample.rows) {
        band = band
          ? [Math.min(band[0], sample.rows[0]), Math.max(band[1], sample.rows[1])]
          : sample.rows;
      }
    }
  }
  widest = Math.max(widest, end - previousAt);
  const points = [start, ...changes, end];
  let longest = 0;
  let longestAt = 0;
  for (let i = 1; i < points.length; i++) {
    const gap = points[i]! - points[i - 1]!;
    if (gap > longest) {
      longest = gap;
      longestAt = points[i - 1]! - start;
    }
  }
  return {
    longestGapMs: longest,
    longestGapStartsAtMs: longestAt,
    samples: inside,
    changes: changes.length,
    stills,
    widestSampleIntervalMs: widest,
    changedRowBand: band,
  };
}

/**
 * Judge a run: every reason it fails, or none.
 *
 * @param backupMs - The backup's length, from the server's own log line.
 * @param report - {@link stillGaps} over the backup.
 */
export function judgeBackupWindow(backupMs: number, report: StillGapReport): string[] {
  const failures: string[] = [];
  if (backupMs < MIN_BACKUP_MS) {
    failures.push(
      `The backup took ${(backupMs / 1000).toFixed(1)} s, under ${MIN_BACKUP_MS / 1000} s: too ` +
        `short to count. Seed more made-up data (DATA_UPDATE_SEED_MB); never lower the bar.`
    );
  }
  if (report.widestSampleIntervalMs > MAX_SAMPLE_INTERVAL_MS) {
    failures.push(
      `Two screen samples were ${(report.widestSampleIntervalMs / 1000).toFixed(1)} s apart, over ` +
        `${MAX_SAMPLE_INTERVAL_MS / 1000} s: too coarse to judge a ${MAX_STILL_GAP_MS / 1000} s bar.`
    );
  }
  if (report.stills === 0) {
    failures.push(
      'No two samples in a row were the same, so the detector cannot tell stillness from noise ' +
        'and its "it moved" means nothing.'
    );
  }
  if (report.changes === 0) {
    failures.push(
      'Nothing on screen changed during the backup. Either the window was not on screen, or the ' +
        'runner may not capture other apps’ windows (look at the saved frames).'
    );
  }
  if (report.longestGapMs > MAX_STILL_GAP_MS) {
    failures.push(
      `The window showed no visible change for ${(report.longestGapMs / 1000).toFixed(1)} s ` +
        `(from ${(report.longestGapStartsAtMs / 1000).toFixed(1)} s into the backup), over ` +
        `${MAX_STILL_GAP_MS / 1000} s. This is a Must for the next release: fix the window, never ` +
        `loosen this check.`
    );
  }
  return failures;
}

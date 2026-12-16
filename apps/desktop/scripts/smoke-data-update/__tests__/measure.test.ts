import { describe, it, expect } from 'vitest';

import {
  changedRows,
  frameHash,
  judgeBackupWindow,
  parseLogDuration,
  stillGaps,
  type Sample,
} from '../measure';

/**
 * The judgement half of the "Updating your data" timing proof. The capture
 * needs a packaged app on a macOS runner (`desktop-smoke.yml`); what can fail
 * silently here is the part that decides, and a judge that cannot fail would
 * pass a frozen window.
 */

/** A bottom-up 32-bit BMP, `rows` tall, each row filled with its own byte. */
function bmp(rows: number[]): Buffer {
  const width = 4;
  const stride = width * 4;
  const header = Buffer.alloc(54);
  header.write('BM', 0, 'latin1');
  header.writeUInt32LE(54, 10);
  header.writeUInt32LE(40, 14);
  header.writeInt32LE(width, 18);
  header.writeInt32LE(rows.length, 22);
  header.writeUInt16LE(32, 28);
  header.writeUInt32LE(0, 30);
  // Bottom-up: the last image row is stored first.
  const pixels = Buffer.concat([...rows].reverse().map((value) => Buffer.alloc(stride, value)));
  return Buffer.concat([header, pixels]);
}

describe('frameHash', () => {
  it('sees a change below the menu bar and ignores one inside it', () => {
    const base = Array.from({ length: 20 }, () => 1);
    const menuBar = [9, ...base.slice(1)];
    const window = [...base.slice(0, 10), 9, ...base.slice(11)];
    expect(frameHash(bmp(menuBar))).toBe(frameHash(bmp(base)));
    expect(frameHash(bmp(window))).not.toBe(frameHash(bmp(base)));
  });

  it('names the rows that changed, counted from the top', () => {
    const base = Array.from({ length: 20 }, () => 1);
    const window = [...base.slice(0, 10), 9, 9, ...base.slice(12)];
    expect(changedRows(bmp(base), bmp(window))).toEqual([10, 11]);
    expect(changedRows(bmp(base), bmp(base))).toBeNull();
  });

  it('refuses a file that is not a BMP', () => {
    expect(() => frameHash(Buffer.alloc(100))).toThrow(/not a BMP/);
  });
});

describe('parseLogDuration', () => {
  it('reads the server’s three shapes', () => {
    expect(parseLogDuration('12.4s')).toBe(12_400);
    expect(parseLogDuration('6m24s')).toBe(384_000);
    expect(parseLogDuration('1h4m')).toBe(3_840_000);
    expect(parseLogDuration('soon')).toBeNull();
  });
});

/** A clock that changes every second, sampled every 250 ms, from 0 to `ms`. */
function ticking(ms: number, frozenFrom = Infinity, frozenTo = -Infinity): Sample[] {
  const samples: Sample[] = [];
  for (let at = 0; at <= ms; at += 250) {
    const second =
      at >= frozenFrom && at < frozenTo ? Math.floor(frozenFrom / 1000) : Math.floor(at / 1000);
    samples.push({ at, hash: `clock-${second}` });
  }
  return samples;
}

describe('judgeBackupWindow', () => {
  it('passes a window whose clock ticks through a 40 s backup', () => {
    const report = stillGaps(ticking(40_000), 0, 40_000);
    expect(report.longestGapMs).toBeLessThanOrEqual(1_000);
    expect(judgeBackupWindow(40_000, report)).toEqual([]);
  });

  it('fails a window that freezes for 6 s', () => {
    const report = stillGaps(ticking(40_000, 10_000, 16_000), 0, 40_000);
    expect(report.longestGapMs).toBe(6_000);
    expect(judgeBackupWindow(40_000, report).join('\n')).toMatch(/no visible change for 6\.0 s/);
  });

  it('fails a backup too short to count', () => {
    expect(judgeBackupWindow(20_000, stillGaps(ticking(20_000), 0, 20_000)).join('\n')).toMatch(
      /too short to count/
    );
  });

  it('fails a detector that never sees a still frame', () => {
    const noise = ticking(40_000).map((sample, i) => ({ ...sample, hash: `noise-${i}` }));
    expect(judgeBackupWindow(40_000, stillGaps(noise, 0, 40_000)).join('\n')).toMatch(
      /cannot tell stillness from noise/
    );
  });

  it('counts the time before the window shows against it', () => {
    const late = ticking(40_000).filter((sample) => sample.at >= 8_000);
    const report = stillGaps(late, 0, 40_000);
    expect(report.widestSampleIntervalMs).toBe(8_000);
    expect(judgeBackupWindow(40_000, report).length).toBeGreaterThan(0);
  });
});

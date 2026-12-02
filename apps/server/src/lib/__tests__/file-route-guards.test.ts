import { describe, it, expect } from 'vitest';
import { parseByteRange } from '../file-route-guards.js';

const SIZE = 100;
const FULL = { kind: 'full' };
const UNSATISFIABLE = { kind: 'unsatisfiable' };
const range = (start: number, end: number) => ({ kind: 'range', start, end });

describe('parseByteRange', () => {
  it.each([
    ['serves the full body when no Range header is present', undefined, FULL],
    ['parses a bounded range (inclusive end)', 'bytes=0-9', range(0, 9)],
    ['treats an open-ended range as running to the last byte', 'bytes=50-', range(50, 99)],
    ['clamps an end that runs past the resource to the last byte', 'bytes=90-999', range(90, 99)],
    ['resolves a suffix range to the final N bytes', 'bytes=-10', range(90, 99)],
    ['clamps a suffix larger than the resource to the whole body', 'bytes=-500', range(0, 99)],
    ['rejects a zero-length suffix as unsatisfiable', 'bytes=-0', UNSATISFIABLE],
  ])('%s', (_title, header, expected) => {
    expect(parseByteRange(header, SIZE)).toEqual(expected);
  });

  it('rejects a start at or past the end as unsatisfiable', () => {
    expect(parseByteRange('bytes=100-', SIZE)).toEqual(UNSATISFIABLE);
    expect(parseByteRange('bytes=150-160', SIZE)).toEqual(UNSATISFIABLE);
  });

  it.each([
    ['rejects an inverted range (start after end) as unsatisfiable', 'bytes=20-10', UNSATISFIABLE],
    ['ignores a non-bytes unit and serves the full body', 'rows=0-9', FULL],
    ['ignores a multi-range list (only single ranges are supported)', 'bytes=0-9,20-29', FULL],
    ['ignores a fully-empty range', 'bytes=-', FULL],
  ])('%s', (_title, header, expected) => {
    expect(parseByteRange(header, SIZE)).toEqual(expected);
  });
});

import { describe, expect, it } from 'vitest';

import { bucketCount, bucketDuration } from '../telemetry-buckets.js';

describe('bucketCount', () => {
  it.each([
    [0, '0'],
    [1, '1'],
    [2, '2-5'],
    [5, '2-5'],
    [6, '6-20'],
    [20, '6-20'],
    [21, '21-50'],
    [50, '21-50'],
    [51, '51+'],
    [10_000, '51+'],
  ])('puts %d in %s', (count, bucket) => {
    expect(bucketCount(count)).toBe(bucket);
  });

  it('rounds a fraction down, so 5.9 agents is still 2-5', () => {
    expect(bucketCount(5.9)).toBe('2-5');
  });

  it('counts a broken counter as 0, never as a large bucket', () => {
    expect(bucketCount(-3)).toBe('0');
    expect(bucketCount(Number.NaN)).toBe('0');
    expect(bucketCount('12' as unknown as number)).toBe('0');
  });

  it('puts an endless count in the top bucket', () => {
    expect(bucketCount(Number.POSITIVE_INFINITY)).toBe('51+');
  });
});

describe('bucketDuration', () => {
  it.each([
    [0, '<1s'],
    [999, '<1s'],
    [1_000, '1-5s'],
    [4_999, '1-5s'],
    [5_000, '5-30s'],
    [29_999, '5-30s'],
    [30_000, '30s-2m'],
    [119_999, '30s-2m'],
    [120_000, '2-10m'],
    [599_999, '2-10m'],
    [600_000, '10m+'],
    [86_400_000, '10m+'],
  ])('puts %d ms in %s', (ms, bucket) => {
    expect(bucketDuration(ms)).toBe(bucket);
  });

  it('counts a negative or missing duration as under a second', () => {
    expect(bucketDuration(-50)).toBe('<1s');
    expect(bucketDuration(Number.NaN)).toBe('<1s');
  });
});

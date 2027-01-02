import { describe, expect, it } from 'vitest';
import { newestTagBelow } from '../shared';

describe('newestTagBelow', () => {
  // The packaged version usually equals the newest release, and Squirrel is
  // never offered the version already running, so the proof must step past it.
  it('picks the newest older release, by number and not by text', () => {
    const tags = ['v0.166.0', 'v0.99.0', 'v0.165.0', 'v0.165.2', 'community-v0.165.9'];
    expect(newestTagBelow(tags, '0.166.0')).toBe('v0.165.2');
  });

  it('answers null when no release is older', () => {
    expect(newestTagBelow(['v1.0.0'], '1.0.0')).toBeNull();
  });
});

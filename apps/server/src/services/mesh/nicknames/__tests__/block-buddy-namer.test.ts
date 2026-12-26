/** The server's half of the pinned Block Buddies values (DOR-3065): an id draws its pinned name. */
import { describe, expect, it } from 'vitest';
import { BLOCK_BUDDY_VECTORS } from '@dorkos/test-utils';
import { blockBuddyNamer } from '../block-buddy-namer.js';

describe('blockBuddyNamer', () => {
  it.each(BLOCK_BUDDY_VECTORS)('gives $agentId its pinned name', (vector) => {
    expect(blockBuddyNamer.baseFor(vector.agentId)).toBe(vector.nickname);
  });

  it('numbers a clash in Roman numerals, up to the last one it allows', () => {
    const { withSuffix, maxSuffix, normalize } = blockBuddyNamer;
    expect([1, 2, 3].map((n) => withSuffix('Example Name', n))).toEqual([
      'Example Name',
      'Example Name II',
      'Example Name III',
    ]);
    expect(() => withSuffix('Example Name', maxSuffix)).not.toThrow();
    expect(() => withSuffix('Example Name', maxSuffix + 1)).toThrow(RangeError);
    expect(normalize('  example   NAME ')).toBe(normalize('Example Name'));
  });
});

/**
 * The client's half of the pinned Block Buddies values (DOR-3065): a stored
 * nickname draws its pinned face, and nothing but the nickname decides it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { css, genome } from 'blockbuddies/genome';
import { nameHash } from 'blockbuddies/names';
import { RENDERER_VERSION } from 'blockbuddies/render';
import { BLOCK_BUDDY_VECTORS } from '@dorkos/test-utils';
import { blockBuddies } from '../block-buddies';

const NICKNAME = 'Example Name';

afterEach(() => vi.restoreAllMocks());

describe('the pinned values', () => {
  it.each(BLOCK_BUDDY_VECTORS)('draws $nickname as pinned', ({ nickname, hash, look }) => {
    expect(nameHash(nickname)).toBe(hash);
    expect(genome(hash).features).toMatchObject(look);
    // The seam draws that buddy, not one seeded some other way.
    expect(blockBuddies.ground(nickname)).toBe(css(genome(hash).derived.palette.ground));
  });

  it('come from the renderer they were pinned on', () => {
    expect(RENDERER_VERSION).toBe('bb-render 1.10.2 (2026-10-22)');
  });
});

describe('draw', () => {
  it('gives each nickname its own face, and each state its own pose', () => {
    const idle = blockBuddies.draw(NICKNAME, 36, 'idle');
    expect(blockBuddies.draw('Example Name II', 36, 'idle')).not.toBe(idle);
    expect(blockBuddies.draw(NICKNAME, 36, 'needs-you')).not.toBe(idle);
  });

  it('draws decoration only: no label, no role, no tooltip and no name', () => {
    for (const expression of ['idle', 'working', 'needs-you', 'error'] as const) {
      const svg = blockBuddies.draw(NICKNAME, 28, expression);
      expect(svg).toMatch(/^<svg/);
      expect(svg).not.toMatch(/role=|aria-label=|<title>|Example/);
    }
  });

  it('answers null for a name it cannot hash, so the caller draws the emoji', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(blockBuddies.ground('...')).toBeNull();
    expect(blockBuddies.draw('...', 28, 'idle')).toBeNull();
    // It draws no face, so it shares none: not with another name, nor its own kind.
    expect(blockBuddies.sameFace(NICKNAME, '!!!')).toBe(false);
    expect(blockBuddies.sameFace('...', '!!!')).toBe(false);
  });
});

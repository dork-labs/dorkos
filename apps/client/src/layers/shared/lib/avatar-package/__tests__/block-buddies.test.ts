/**
 * The client's half of the pinned Block Buddies values (DOR-3065): a stored
 * nickname draws its pinned face, and nothing but the nickname decides it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { css, genome } from 'blockbuddies/genome';
import { nameHash } from 'blockbuddies/names';
import { draw as paintBuddy, RENDERER_VERSION, stillOptions } from 'blockbuddies/render';
import { BLOCK_BUDDY_VECTORS } from '@dorkos/test-utils';
import { blockBuddies } from '../block-buddies';
import type { AvatarClip, AvatarExpression } from '../types';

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

/** Everything one picture tells a canvas, as a flat list, so two pictures can be compared. */
function picture(paint: (context: CanvasRenderingContext2D) => void): (string | number)[] {
  const told: (string | number)[] = [];
  const context = new Proxy(
    {},
    {
      get:
        (_target, method) =>
        (...values: number[]) =>
          told.push(String(method), ...values),
      set: () => true,
    }
  );
  paint(context as CanvasRenderingContext2D);
  return told;
}

/** The same shapes in the same order, none of them more than a pixel or two out at 96. */
function expectSamePicture(actual: (string | number)[], expected: (string | number)[]): void {
  expect(actual).toHaveLength(expected.length);
  expect(actual.length).toBeGreaterThan(0);
  const furthest = actual.map((value, index) => {
    const other = expected[index];
    if (typeof value === 'number' && typeof other === 'number') return Math.abs(value - other);
    return value === other ? 0 : Infinity;
  });
  expect(Math.max(...furthest)).toBeLessThan(2);
}

describe('play', () => {
  const still = (size: number, expression: AvatarExpression) =>
    picture((context) =>
      paintBuddy(context, genome(nameHash(NICKNAME)), { ...stillOptions(expression), size })
    );

  // A movement is laid over the still drawing and taken away, so any gap between
  // the two is a jump on screen.
  it.each<[string, number, AvatarClip, AvatarExpression, AvatarExpression]>([
    [
      'needing you, in a list',
      18,
      { kind: 'change', from: 'working', to: 'needs-you', loop: false },
      'idle',
      'needs-you',
    ],
    [
      'starting work',
      28,
      { kind: 'change', from: 'idle', to: 'working', loop: false },
      'idle',
      'working',
    ],
    [
      'finishing work',
      28,
      { kind: 'change', from: 'working', to: 'idle', loop: false },
      'working',
      'idle',
    ],
    [
      'needing you',
      28,
      { kind: 'change', from: 'working', to: 'needs-you', loop: false },
      'working',
      'needs-you',
    ],
    [
      'an error',
      96,
      { kind: 'change', from: 'needs-you', to: 'error', loop: false },
      'needs-you',
      'error',
    ],
    ['a nudge', 18, { kind: 'nudge' }, 'needs-you', 'needs-you'],
    ['a blink', 96, { kind: 'blink', turn: 3 }, 'idle', 'idle'],
  ])('joins the still drawing at both ends: %s', (_name, size, clip, from, to) => {
    const play = blockBuddies.play(NICKNAME, size, clip)!;
    expectSamePicture(
      picture((context) => play.paint(context, 0)),
      still(size, from)
    );
    expectSamePicture(
      picture((context) => play.paint(context, play.ms)),
      still(size, to)
    );
    // And it does move in between.
    expect(picture((context) => play.paint(context, play.ms / 2))).not.toEqual(still(size, to));
  });

  it('keeps the smallest face at rest while it works, where the pose would hide an eye', () => {
    expect(blockBuddies.draw(NICKNAME, 18, 'working')).toBe(
      blockBuddies.draw(NICKNAME, 18, 'idle')
    );
    const start: AvatarClip = { kind: 'change', from: 'idle', to: 'working', loop: false };
    expect(blockBuddies.play(NICKNAME, 18, start)).toBeNull();
    expect(blockBuddies.draw(NICKNAME, 24, 'working')).not.toBe(
      blockBuddies.draw(NICKNAME, 24, 'idle')
    );
  });

  it('ends an entrance, and starts a loop, on the still drawing', () => {
    const enter = blockBuddies.play(NICKNAME, 96, { kind: 'enter' })!;
    expectSamePicture(
      picture((context) => enter.paint(context, enter.ms)),
      still(96, 'idle')
    );
    const loop = blockBuddies.play(NICKNAME, 96, { kind: 'loop' })!;
    expectSamePicture(
      picture((context) => loop.paint(context, 0)),
      still(96, 'working')
    );
  });

  it('leaves the working loop from wherever the block has slid to', () => {
    const loop = blockBuddies.play(NICKNAME, 96, { kind: 'loop' })!;
    const change = blockBuddies.play(NICKNAME, 96, {
      kind: 'change',
      from: 'working',
      to: 'idle',
      loop: false,
      workedFor: loop.workedFor!(3_300),
    })!;
    expect(loop.ms).toBe(Infinity);
    expectSamePicture(
      picture((context) => change.paint(context, 0)),
      picture((context) => loop.paint(context, 3_300))
    );
  });
});

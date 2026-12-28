/**
 * Block Buddies as an avatar package, and the only client module that imports
 * `blockbuddies` (DOR-3065).
 *
 * It is reached by one dynamic `import()` in `./store`, so with the experiment
 * off the package is never fetched and the entry chunk does not grow.
 *
 * @module shared/lib/avatar-package/block-buddies
 */
import { css, genome, traitLine, type BuddyGenome } from 'blockbuddies/genome';
import { nameHash } from 'blockbuddies/names';
import {
  behaviour,
  draw as paintBuddy,
  pose,
  render,
  stillOptions,
  type BuddyRenderOptions,
} from 'blockbuddies/render';
import type { AvatarClip, AvatarExpression, AvatarPackage, AvatarPlay } from './types';

/** The most drawings kept: one agent in several states and sizes costs several. */
const MAX_DRAWINGS = 512;

const hashes = new Map<string, ReturnType<typeof nameHash> | null>();
const buddies = new Map<string, BuddyGenome | null>();
const drawings = new Map<string, string>();

/** Under this many pixels the package draws its mini face crop, whose still differs. */
const MINI_PX = 24;

/**
 * The pose a face takes at a size. A working mini slides its face left, under the
 * tile's own rim, which covers part of an eye on most of them. So it stays at rest.
 */
function posed(expression: AvatarExpression, size: number): AvatarExpression {
  return expression === 'working' && size < MINI_PX ? 'idle' : expression;
}

/** A nickname's hash, or null when it has nothing to hash, such as `!!!`. */
function hashOf(nickname: string): ReturnType<typeof nameHash> | null {
  const known = hashes.get(nickname);
  if (known !== undefined) return known;
  let hash: ReturnType<typeof nameHash> | null = null;
  try {
    hash = nameHash(nickname);
  } catch (error) {
    console.warn('[block-buddies] could not hash a nickname', error);
  }
  hashes.set(nickname, hash);
  return hash;
}

/** The buddy a nickname names: `genome(nameHash(nickname))`, and nothing else ever. */
function buddyOf(nickname: string): BuddyGenome | null {
  const known = buddies.get(nickname);
  if (known !== undefined) return known;
  const hash = hashOf(nickname);
  let buddy: BuddyGenome | null = null;
  try {
    buddy = hash === null ? null : genome(hash);
  } catch (error) {
    console.warn('[block-buddies] could not build a buddy', error);
  }
  buddies.set(nickname, buddy);
  return buddy;
}

function ground(nickname: string): string | null {
  const buddy = buddyOf(nickname);
  return buddy && css(buddy.derived.palette.ground);
}

/** The hash is all a face is drawn from, so it alone says whether two are one. */
function sameFace(nickname: string, other: string): boolean {
  const hash = hashOf(nickname);
  return hash !== null && hash === hashOf(other);
}

/**
 * The package's accessible label and title are stripped: the face is decoration,
 * the row's own text names the agent, and a native `<title>` would pop a tooltip
 * saying "working" over a row. The nickname never reaches the markup, because it
 * is hashed first. Under 24 pixels the package draws its mini face crop.
 */
function draw(nickname: string, size: number, expression: AvatarExpression): string | null {
  const key = `${size}·${expression}·${nickname}`;
  const known = drawings.get(key);
  if (known !== undefined) {
    // Re-insert, so the map's order is least recently used first.
    drawings.delete(key);
    drawings.set(key, known);
    return known;
  }
  const buddy = buddyOf(nickname);
  if (!buddy) return null;
  const svg = render(buddy, { ...stillOptions(posed(expression, size)), size })
    .replace(/ role="img"/, '')
    .replace(/ aria-label="[^"]*"/, '')
    .replace(/<title>[^<]*<\/title>/, '');
  if (drawings.size >= MAX_DRAWINGS) {
    const oldest = drawings.keys().next().value;
    if (oldest !== undefined) drawings.delete(oldest);
  }
  drawings.set(key, svg);
  return svg;
}

/** How long the renderer takes to change pose. */
const CHANGE_MS = 200;
/** How far into its first slide a working buddy matches its own still pose. */
const SLID_MS = 35;
/** The renderer nudges once at the start of every 12 seconds, for this long. */
const NUDGE = { at: 12_000, ms: 700 };
/** One blink, and the step used to look for it. */
const BLINK = { ms: 180, step: 30 };

/** A mode's still pose with its clock running. The caller moves `t`. */
function movingOptions(mode: AvatarExpression, size: number): BuddyRenderOptions {
  return { ...stillOptions(mode), size, motion: 'active-only' };
}

/** The clock time a mode's still pose is drawn at. */
const stillAt = (mode: AvatarExpression): number => Number(stillOptions(mode).t);

/** When a buddy's `turn`th blink starts on the renderer's clock, which keeps its own seeded rhythm. */
function blinkAt(buddy: BuddyGenome, options: BuddyRenderOptions, turn: number): number | null {
  const { blinkOffset, blinkPeriod } = behaviour(buddy);
  const from = blinkOffset + turn * blinkPeriod;
  // The renderer moves each blink by up to a tenth of the period.
  for (let t = from; t <= from + blinkPeriod * 0.1 + BLINK.ms; t += BLINK.step) {
    const { blinkY } = pose(buddy, { ...options, t }).pose;
    if (Math.min(...blinkY) < 1) return t - BLINK.step;
  }
  return null;
}

function play(nickname: string, size: number, clip: AvatarClip): AvatarPlay | null {
  const buddy = buddyOf(nickname);
  if (!buddy) return null;
  const from = (options: BuddyRenderOptions, start = 0) => {
    // `changed` is asked just before each paint, so its answer is what gets painted.
    let seen = '';
    return {
      changed: (t: number) => {
        const look = JSON.stringify(pose(buddy, { ...options, t: start + t }));
        const isNew = look !== seen;
        seen = look;
        return isNew;
      },
      paint: (context: CanvasRenderingContext2D, t: number) => {
        paintBuddy(context, buddy, { ...options, t: start + t });
      },
    };
  };
  switch (clip.kind) {
    case 'change': {
      const { workedFor } = clip;
      const [was, to] = [posed(clip.from, size), posed(clip.to, size)];
      if (was === to) return null;
      // A full buddy starts work by sliding a block, so the change runs on until the
      // block sits where the still pose holds it. `hover` is what lets it slide.
      const slides = to === 'working';
      const options = {
        ...movingOptions(to, size),
        hover: slides || workedFor !== undefined,
        from: { state: was, t: workedFor ?? stillAt(was) },
      };
      return clip.loop && slides
        ? {
            ...from(options),
            ms: Infinity,
            workedFor: (t) => Math.max(0, t - CHANGE_MS),
          }
        : { ...from(options), ms: CHANGE_MS + (slides ? SLID_MS : 0) };
    }
    case 'loop':
      return {
        ...from({ ...movingOptions('working', size), hover: true }, SLID_MS),
        ms: Infinity,
        workedFor: (t) => t + SLID_MS,
      };
    case 'nudge':
      return { ...from(movingOptions('needs-you', size), NUDGE.at), ms: NUDGE.ms };
    case 'blink': {
      const options = { ...movingOptions('idle', size), motion: 'full' };
      const at = blinkAt(buddy, options, clip.turn);
      return at === null ? null : { ...from(options, at), ms: BLINK.ms + BLINK.step };
    }
    case 'enter':
      return {
        ...from({ ...movingOptions('idle', size), entrance: true }),
        ms: behaviour(buddy).entranceMs,
      };
  }
}

function blinkEvery(nickname: string): number {
  const buddy = buddyOf(nickname);
  return buddy ? behaviour(buddy).blinkPeriod : Infinity;
}

function describe(nickname: string): string | null {
  const buddy = buddyOf(nickname);
  return buddy && traitLine(buddy);
}

/** The Block Buddies package. */
export const blockBuddies: AvatarPackage = {
  id: 'block-buddies',
  ground,
  sameFace,
  draw,
  play,
  blinkEvery,
  describe,
};

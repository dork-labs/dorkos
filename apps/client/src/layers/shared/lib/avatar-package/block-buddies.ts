/**
 * Block Buddies as an avatar package, and the only client module that imports
 * `blockbuddies` (DOR-3065).
 *
 * It is reached by one dynamic `import()` in `./store`, so with the experiment
 * off the package is never fetched and the entry chunk does not grow.
 *
 * @module shared/lib/avatar-package/block-buddies
 */
import { css, genome, type BuddyGenome } from 'blockbuddies/genome';
import { nameHash } from 'blockbuddies/names';
import { render, stillOptions } from 'blockbuddies/render';
import type { AvatarExpression, AvatarPackage } from './types';

/** The most drawings kept: one agent in several states and sizes costs several. */
const MAX_DRAWINGS = 512;

const hashes = new Map<string, ReturnType<typeof nameHash> | null>();
const buddies = new Map<string, BuddyGenome | null>();
const drawings = new Map<string, string>();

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
  const svg = render(buddy, { ...stillOptions(expression), size })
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

/** The Block Buddies package. */
export const blockBuddies: AvatarPackage = { id: 'block-buddies', ground, sameFace, draw };

/**
 * Types for `blockbuddies`, the Block Buddies genome and renderer (DOR-3065).
 *
 * The package ships no declarations of its own. This describes only what DorkOS
 * calls, from the package's README and the header comments of its source, not
 * the whole surface.
 *
 * @module types/blockbuddies
 */
declare module 'blockbuddies/genome' {
  /** An HSL colour as the genome stores it. */
  export interface BuddyColor {
    h: number;
    s: number;
    l: number;
  }

  /** One buddy's frozen features. DorkOS draws with the ground colour; a test reads the look. */
  export interface BuddyGenome {
    hash: string;
    features: { scheme: string; hue: string };
    derived: { palette: { ground: BuddyColor } };
  }

  /** The buddy a hash always draws. */
  export function genome(hash: string): BuddyGenome;
  /** The buddy's palette in a few words, such as "Night · Cobalt". */
  export function traitLine(buddy: BuddyGenome): string;
  /** A genome colour as a CSS string. */
  export function css(color: BuddyColor): string;
}

declare module 'blockbuddies/names' {
  /** The seed a nickname gives {@link genome}. Throws when the name holds no letter, digit or emoji. */
  export function nameHash(nickname: string): string;
}

declare module 'blockbuddies/render' {
  import type { BuddyGenome } from 'blockbuddies/genome';

  /** The states DorkOS draws. The package has more; they need data DorkOS lacks yet. */
  export type BuddyMode = 'idle' | 'working' | 'needs-you' | 'error' | 'offline';

  /** Options for a held pose. `size` is the tile's side in pixels. */
  export interface BuddyRenderOptions {
    size: number;
    [option: string]: unknown;
  }

  /** Which renderer drew it. A new one can change pixels, so upgrades are on purpose. */
  export const RENDERER_VERSION: string;
  /** The buddy as one SVG string. */
  export function render(buddy: BuddyGenome, options: BuddyRenderOptions): string;
  /** The same picture at `options.t`, drawn on a canvas at (0, 0). */
  export function draw(
    context: CanvasRenderingContext2D,
    buddy: BuddyGenome,
    options: BuddyRenderOptions
  ): unknown;
  /** The pose behind one moment, as plain numbers. `blinkY` is how open each eye is, 1 to 0. */
  export function pose(
    buddy: BuddyGenome,
    options: BuddyRenderOptions
  ): { pose: { blinkY: [number, number] } };
  /** How this buddy moves, seeded by its hash. Times are milliseconds. */
  export function behaviour(buddy: BuddyGenome): {
    blinkPeriod: number;
    blinkOffset: number;
    entranceMs: number;
  };
  /** The options for a mode's still pose, as a list shows it: nothing loops. */
  export function stillOptions(mode: BuddyMode): Record<string, unknown>;
}

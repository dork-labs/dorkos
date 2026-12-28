/**
 * What an avatar package is to DorkOS (DOR-3065): something that draws an agent
 * from its nickname. `AvatarView` (`shared/ui`) draws through this shape, so no
 * avatar names the package behind it. Block Buddies is the only one today.
 *
 * @module shared/lib/avatar-package/types
 */

/** What an agent's face is doing. A state changes the pose, never whose face it is. */
export type AvatarExpression = 'idle' | 'working' | 'needs-you' | 'error';

/** One short movement. The motion engine decides when; the package decides how it looks. */
export type AvatarClip =
  /** From one pose to another. */
  | {
      kind: 'change';
      from: AvatarExpression;
      to: AvatarExpression;
      /** How long `from` had been looping, when it was: see {@link AvatarPlay.workedFor}. */
      workedFor?: number;
      /** Carry straight on into the working loop. */
      loop: boolean;
    }
  /** The working loop, starting from the still working pose. */
  | { kind: 'loop' }
  /** One reminder from a face that needs you. */
  | { kind: 'nudge' }
  /** The face's `turn`th blink. */
  | { kind: 'blink'; turn: number }
  /** The first appearance. */
  | { kind: 'enter' };

/** A clip ready to play. It starts from one still pose and ends on another. */
export interface AvatarPlay {
  /** How long it runs, in milliseconds. `Infinity` for a loop. */
  ms: number;
  /**
   * Draw one moment, filling a square of the size the clip was asked for.
   *
   * @param context - Where to draw, already cleared and scaled.
   * @param t - Milliseconds since it began.
   */
  paint(context: CanvasRenderingContext2D, t: number): void;
  /**
   * Whether the picture at `t` differs from the last one asked about. Ask just
   * before painting, and paint whenever it says yes: a working face holds still
   * more than half the time, and those frames need no drawing.
   */
  changed(t: number): boolean;
  /** A loop only: how long the work itself had run at `t`, so a change can leave from there. */
  workedFor?(t: number): number;
}

/** A loaded set of drawings. */
export interface AvatarPackage {
  /** The package's name, for the markup and for logs. */
  readonly id: string;
  /**
   * The colour behind this agent's face, or `null` when the package cannot draw
   * it. The caller then draws the face it would have had without a package.
   *
   * @param nickname - The agent's stored nickname.
   */
  ground(nickname: string): string | null;
  /**
   * Whether two nicknames draw one face, however differently they are spelled.
   *
   * @param nickname - One agent's stored nickname.
   * @param other - Another agent's.
   */
  sameFace(nickname: string, other: string): boolean;
  /**
   * One still pose as an SVG string, holding no text of its own.
   *
   * @param nickname - The agent's stored nickname.
   * @param size - The tile's side in pixels.
   * @param expression - The pose to hold.
   */
  draw(nickname: string, size: number, expression: AvatarExpression): string | null;
  /**
   * One movement, or `null` when there is nothing to play.
   *
   * @param nickname - The agent's stored nickname.
   * @param size - The tile's side in pixels.
   * @param clip - Which movement.
   */
  play(nickname: string, size: number, clip: AvatarClip): AvatarPlay | null;
  /**
   * How long this face goes between blinks, in milliseconds.
   *
   * @param nickname - The agent's stored nickname.
   */
  blinkEvery(nickname: string): number;
  /**
   * What the face looks like in a few words, or `null` when it cannot be drawn.
   *
   * @param nickname - The agent's stored nickname.
   */
  describe(nickname: string): string | null;
}

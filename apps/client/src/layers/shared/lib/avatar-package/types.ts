/**
 * What an avatar package is to DorkOS (DOR-3065): something that draws an agent
 * from its nickname. `AvatarView` (`shared/ui`) draws through this shape, so no
 * avatar names the package behind it. Block Buddies is the only one today.
 *
 * @module shared/lib/avatar-package/types
 */

/** What an agent's face is doing. A state changes the pose, never whose face it is. */
export type AvatarExpression = 'idle' | 'working' | 'needs-you' | 'error';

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
}

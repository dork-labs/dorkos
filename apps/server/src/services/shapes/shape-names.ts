/**
 * What a Shape may be called, and how the Shape doors refuse a name: the
 * capability that applies one (`shape-apply-capability.ts`) and the one that forks one
 * (`shape-fork-capability.ts`) say the same.
 *
 * @module services/shapes/shape-names
 */

/** Kebab-case, as a manifest's `name` must be. */
const SHAPE_NAME_RE = /^[a-z][a-z0-9-]*$/;

/**
 * Whether a value is a Shape name.
 *
 * SECURITY: a Shape's name is joined into filesystem paths
 * (`{dorkHome}/shapes/<name>/...`), and a path segment arrives URL-decoded, so
 * a crafted `..%2F..%2Fsecret` reaches a handler as `../../secret`. Every door
 * that takes a name refuses one that is not a slug before any resolution.
 *
 * @param name - The name, as sent.
 */
export function isShapeName(name: string): boolean {
  return SHAPE_NAME_RE.test(name);
}

/**
 * What a door says to a name that is not a Shape name.
 *
 * @param name - The name, as sent.
 */
export function notAShapeName(name: string): string {
  return `'${name}' isn’t a Shape name. Use lowercase letters, digits and dashes.`;
}

/**
 * What a door says when no Shape has that name.
 *
 * @param name - The Shape name asked for.
 */
export function shapeNotInstalled(name: string): string {
  return `No Shape called '${name}' is installed.`;
}

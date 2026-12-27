/**
 * What a `package-source` bar guards: the two writes that change where packages come from.
 * `capabilities.ts` re-exports all of it, through `capability-caller-bars.ts`.
 *
 * @module capability-package-source
 */

/**
 * The package-source write a `package-source` bar answers for
 * (`HttpSurface.packageSourceWrite`): a closed list, since each has sentences of its own.
 *
 * - `add`: `POST /api/marketplace/sources`, which also asks "Confirm it's you" under
 *   `where packages come from`.
 * - `remove`: `DELETE /api/marketplace/sources`, which runs at once.
 */
export const PACKAGE_SOURCE_WRITES = ['add', 'remove'] as const;

/** One of {@link PACKAGE_SOURCE_WRITES}. */
export type PackageSourceWrite = (typeof PACKAGE_SOURCE_WRITES)[number];

declare module './capabilities.js' {
  interface HttpSurface {
    /** With `callerBar: 'package-source'`, which write it is, for the refusal's sentence. */
    packageSourceWrite?: PackageSourceWrite;
  }
}

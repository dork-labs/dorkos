/**
 * What a capability about the owner's spaces declares: the extra check its `space-owner` bar runs,
 * and which of them answer while the spaces experiment is off. `capabilities.ts` re-exports all of
 * it, through `capability-caller-bars.ts`.
 *
 * @module capability-space-bar
 */

/**
 * The extra checks a `space-owner` bar may run (`HttpSurface.spaceOwnerCheck`). Each only refuses
 * more. A closed list: a new one is an edit here, with its routes named.
 *
 * - `person-only`, asked first: no agent, approval token or key of any kind, so a refused caller
 *   learns nothing about which connections exist (`/api/community-connections/:ref/space/*`).
 * - `no-agents`, asked last: what only the owner does in a space, never an agent
 *   (`/api/communities/:ref/standing` and its siblings).
 */
export const SPACE_OWNER_CHECKS = ['person-only', 'no-agents'] as const;

/** One of {@link SPACE_OWNER_CHECKS}. */
export type SpaceOwnerCheck = (typeof SPACE_OWNER_CHECKS)[number];

/**
 * What answers while the spaces experiment is off (`HttpSurface.spaceGate`, spec
 * `official-community-space` D5). Anything else is `404 spaces_disabled`, before any bar.
 *
 * - `ref`: the space the call names in `ref`, when it is the official one.
 * - `official-link`: a call whose `url` is the official space's link.
 * - `official-only`: the call, with its handler answering for the official space alone.
 */
export const SPACE_GATES = ['ref', 'official-link', 'official-only'] as const;

/** One of {@link SPACE_GATES}. */
export type SpaceGate = (typeof SPACE_GATES)[number];

declare module './capabilities.js' {
  interface HttpSurface {
    /** With `callerBar: 'space-owner'`, one more check it runs. */
    spaceOwnerCheck?: SpaceOwnerCheck;
    /** With `callerBar: 'space-owner'`, what answers while spaces are off. */
    spaceGate?: SpaceGate;
  }
}

/**
 * What a `place` bar says: the sentences of the doors that ask only where a caller is, never who.
 * `capabilities.ts` re-exports all of it, through `capability-caller-bars.ts`.
 *
 * @module capability-place-bar
 */

/**
 * The whole sentences a `place` bar may refuse with (`HttpSurface.placeSentence`,
 * `operator_only`), each the one its route's door says. Only these are ever sent, so a new one is
 * an edit here, with its route named.
 */
export const PLACE_SENTENCES = [
  // What runs on this computer for OpenCode (`/api/runtimes/opencode/ollama`, and its models).
  'Runtime connect actions are only available on this computer.',
  // The DorkOS model setup's list (`GET /api/runtimes/doe/credits-models`).
  'Model setup is only available on this computer.',
  // The page a sign-in ends on (`/api/sign-in-landings/:id`, and its retry).
  'Open this on the computer DorkOS runs on.',
] as const;

/** One of {@link PLACE_SENTENCES}. */
export type PlaceSentence = (typeof PLACE_SENTENCES)[number];

declare module './capabilities.js' {
  interface HttpSurface {
    /** With `callerBar: 'place'`, what a caller that is not at this computer reads. */
    placeSentence?: PlaceSentence;
  }
}

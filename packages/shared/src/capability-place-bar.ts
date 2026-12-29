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

/**
 * What an `account-owner` bar that also asks where the caller is says to one elsewhere
 * (`HttpSurface.accountOwnerPlace`, `operator_only`). Only these are ever sent.
 */
export const ACCOUNT_OWNER_PLACE_SENTENCES = [
  // Finishing the first run (`onboarding.apply_first_run`).
  'Setup is only available on this computer.',
] as const;

/** One of {@link ACCOUNT_OWNER_PLACE_SENTENCES}. */
export type AccountOwnerPlaceSentence = (typeof ACCOUNT_OWNER_PLACE_SENTENCES)[number];

declare module './capabilities.js' {
  interface HttpSurface {
    /** With `callerBar: 'place'`, what a caller that is not at this computer reads. */
    placeSentence?: PlaceSentence;
    /**
     * With `callerBar: 'account-owner'`, ask first where the caller is: at this computer or on an
     * encrypted connection, else this sentence. It only refuses more, so the bar's pass means the
     * same.
     */
    accountOwnerPlace?: AccountOwnerPlaceSentence;
  }
}

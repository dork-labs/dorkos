/**
 * What a `decision-authority` bar may guard besides a permission write, and the sentences it may
 * then refuse with. `capabilities.ts` re-exports all of it, through `capability-caller-bars.ts`.
 *
 * @module capability-decision-subjects
 */

/**
 * What a `decision-authority` bar guards when it is not a permission write
 * (`HttpSurface.decisionSubject`): a closed list, each one the person check a hand route runs, in
 * that route's order, codes and sentences (`lib/http/decision-subject-bar.ts`). A new one is an
 * edit here, with its route named. Every one refuses an agent and an approval token; with login on
 * every one but the two `agent files` subjects also asks for a browser session, never an API key.
 *
 * - `agent instructions`: reading what agents are told (`GET /api/agent-instructions`,
 *   `GET /api/agents/:id/instructions`): the permission writes' two bars, `401` when signed out.
 * - `syncing agent files`, `moving a skill`: `POST /api/harness/syncs` and `/adopt`:
 *   `resolveDecisionAuthority` alone, so with login on an API key passes, as it did there; always
 *   `person_only`.
 * - `unlinking a dev link`, `a held-back package`, `keeping changed files`: the marketplace's
 *   (`routes/marketplace/`): `operator_only` for an agent, an approval token or nobody signed in,
 *   then `person_only` for an API key.
 * - `an account's usage check`, `which account folders are hidden`: a Claude account's
 *   (`routes/runtimes.ts`): the browser session first, then the agent check, both `person_only`.
 */
export const DECISION_SUBJECTS = [
  'agent instructions',
  'syncing agent files',
  'moving a skill',
  'unlinking a dev link',
  'a held-back package',
  'keeping changed files',
  "an account's usage check",
  'which account folders are hidden',
] as const;

/** One of {@link DECISION_SUBJECTS}. */
export type DecisionSubject = (typeof DECISION_SUBJECTS)[number];

/**
 * The whole sentences a {@link DecisionSubject} may refuse with, each the one its hand route says.
 * Only these, and the cookie bar's own ("Only a person signed in to DorkOS can change …") for the
 * two Claude account subjects, are ever sent, so a new one is an edit here.
 */
export const DECISION_SUBJECT_SENTENCES = [
  'Only a person can read this view. Agents can read the template.',
  'Only a person can sync agent files, in DorkOS.',
  'Only a person can move a skill, in DorkOS.',
  'Only you can unlink a dev link, not an agent.',
  'DorkOS requires sign-in. Unlink this in the app.',
  'Only you can decide whether a held-back package runs, not an agent.',
  'DorkOS requires sign-in. In the app, open Marketplace, Installed, and press Review.',
  'Only you can keep these files as yours, not an agent.',
  'DorkOS requires sign-in. In the app, open Marketplace, Installed, then press Keep these as mine.',
  'Only a person can start an account check here. Agents use the accounts_probe tool.',
  'Only a person can hide an account folder.',
] as const;

/** One of {@link DECISION_SUBJECT_SENTENCES}. */
export type DecisionSubjectSentence = (typeof DECISION_SUBJECT_SENTENCES)[number];

declare module './capabilities.js' {
  interface HttpSurface {
    /**
     * With `callerBar: 'decision-authority'`, what it guards when it is not a permission write
     * ({@link DecisionSubject}); absent, the permission writes' bars and their one sentence.
     */
    decisionSubject?: DecisionSubject;
  }
}

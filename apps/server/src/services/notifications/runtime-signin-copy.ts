/**
 * The `signin.required` notice: what it carries and what its rows say.
 *
 * @module services/notifications/runtime-signin-copy
 */
import { runtimeDisplayName } from '@dorkos/shared/agent-runtime';

/** What a `signin.required` notice carries, on both of its edges. */
export interface SigninRequiredPayload {
  /** The account whose sign-in stopped working. */
  accountRoot?: string;
  /** Its display name, never a credential. */
  accountName?: string;
  /** The runtime type, e.g. `claude-code`. */
  runtime: string;
  /**
   * When THIS sign-in episode started. ISO 8601 UTC.
   *
   * **Not decoration — it is the episode's identity**, for exactly the reason
   * `session.error` carries one. A credential can expire, be renewed, and
   * expire again, and those are two different things to be told about. Keyed
   * on the runtime alone, the escalation ledger's "already escalated?" check
   * would read the first episode's row forever and silently suppress every
   * later phone ping (DOR-1387's shape, avoided here by construction).
   *
   * Stamped once by the watch that noticed (`runtime-signin-watch.ts`) and
   * carried verbatim to the resolution, so both edges build the same key.
   */
  since: string;
  /**
   * When a turn got through again, or a saved key ended the episode. ISO 8601 UTC, and
   * present ONLY on the resolution edge.
   *
   * Its absence is what tells the two edges apart, which they have to be: this
   * kind writes a row at both, and one `title` builder serves both. Without
   * it the "it is working again" row would repeat the failure row's sentence
   * word for word, and the inbox would show the same line twice for one
   * episode. Deliberately NOT part of the kind's `dedupeKey` — an episode is
   * identified by when it began, so both rows and the escalation timer file
   * under one string.
   */
  clearedAt?: string;
  /**
   * True when boot closed this episode rather than a working turn ending it.
   *
   * **The one resolution DorkOS cannot vouch for.** The episode store is in
   * memory, so a server killed mid-episode leaves a raise row no recovery edge
   * will ever answer, and boot closes it so history stops reading as the
   * present tense (`emitters/runtime-signin.ts`). What boot knows is that
   * nobody can find out any more — not that the sign-in works. So the row says
   * that instead of claiming an all-clear it has not seen.
   */
  closedAtBoot?: boolean;
  /**
   * `key` when a saved API key ended the episode, not the sign-in working again.
   * A Claude account is still signed out, so nothing may say it is back.
   */
  clearedBy?: 'key';
  /** True when chats on DorkOS credits could be had as the key was saved: they never use it. */
  exceptCredits?: boolean;
}

/** Account-aware wording for the immutable raise and recovery history rows. */
export function runtimeSigninTitle(p: SigninRequiredPayload): string {
  const name = p.accountName ?? runtimeDisplayName(p.runtime);
  if (!p.clearedAt) return `Your ${name} sign-in stopped working`;
  if (p.closedAtBoot) return `DorkOS restarted while your ${name} sign-in was broken`;
  // OpenCode's key is its sign-in, so there "working again" is true.
  if (p.clearedBy === 'key' && p.runtime === 'claude-code') {
    return p.exceptCredits
      ? 'Claude chats now use your API key, billed per use, except chats on credits.'
      : 'Claude chats now use your API key, billed per use.';
  }
  return `Your ${name} sign-in is working again`;
}

/** Distinguish an orphaned episode from proof that a credential works. */
export function runtimeSigninBody(p: SigninRequiredPayload): string | undefined {
  if (!p.clearedAt) return 'Its tasks and replies wait until you sign in.';
  return p.closedAtBoot ? 'Sign in again if it still needs you.' : undefined;
}

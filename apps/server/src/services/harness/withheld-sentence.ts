/**
 * What the sync status says about a package whose hooks are held back.
 *
 * The commands themselves are deliberately absent: see
 * `HarnessPendingApproval` in `@dorkos/shared/harness-schemas`.
 *
 * @module services/harness/withheld-sentence
 */
import type { HarnessPendingApproval } from '@dorkos/shared/harness-schemas';
import type { WithheldHooks } from './project-with-consent.js';

/**
 * One sentence per reason. `satisfies Record<…['reason'], …>` so a new reason
 * cannot be added to the wire without a sentence for it.
 */
const WITHHELD_SENTENCE = {
  unasked: (pkg: string) => `${pkg} wants to run commands. Approve it to share its hooks.`,
  // No yes could make these run, so the sentence never offers one (DOR-3448).
  unpinnable: (pkg: string) =>
    `${pkg}'s commands can't be approved, because DorkOS can't check what they run. ` +
    `To run them, install ${pkg} through DorkOS. ` +
    // A dev link pins nothing, so it is offered only for a package of your own.
    `If it's a package you're developing, link its folder as a dev link instead.`,
  refused: (pkg: string) =>
    `You turned down ${pkg}'s commands. dorkos harness hooks --revoke ${pkg} undoes that.`,
  'unreadable-config': () =>
    "DorkOS couldn't read your settings, so nothing was installed on a guess.",
} satisfies Record<HarnessPendingApproval['reason'], (pkg: string) => string>;

/**
 * Why a package is held back, as the status reports it.
 *
 * On Full, a package whose hooks name no file DorkOS can pin is withheld as
 * `unasked` by the consent seam, but nobody can be asked about it: no yes would
 * let it run. The status calls it `unpinnable` instead (DOR-3448).
 *
 * @param held - One withheld package.
 * @returns The reason the status response carries.
 */
export function withheldReason(held: WithheldHooks): HarnessPendingApproval['reason'] {
  return held.unpinnable ? 'unpinnable' : held.reason;
}

/**
 * The sentence a withheld package's cells carry.
 *
 * @param held - One withheld package.
 * @returns The sentence, with why the settings file could not be read when that is the reason.
 */
export function withheldSentence(held: WithheldHooks): string {
  const sentence = WITHHELD_SENTENCE[withheldReason(held)](held.request.packageName);
  return held.unreadable === undefined ? sentence : `${sentence} ${held.unreadable}`;
}

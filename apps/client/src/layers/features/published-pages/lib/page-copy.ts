/**
 * The words the Published pages screen says about a page and about a refusal
 * (spec `publish-and-share` §12.2, §12.6).
 *
 * @module features/published-pages/lib/page-copy
 */
import type {
  PageListAddOutput,
  PageOpen,
  PageRow,
  PageUpdateOutput,
} from '@dorkos/shared/publishing-schemas';
import { responseErrorDetails } from '@/layers/shared/lib';

/**
 * Who can open a page beyond its owner, in a person's words. The owner can
 * always open it; a page shared on the account site says so here too.
 *
 * @param waysIn - The page's ways in.
 */
export function whoCanOpen(waysIn: PageRow['waysIn']): string {
  if (waysIn.link) return 'Anyone with the link';
  const ways = [
    ...(waysIn.password ? ['People with the password'] : []),
    ...(waysIn.list ? ['People on its list'] : []),
  ];
  return ways.length > 0 ? ways.join(' · ') : 'Only you';
}

/**
 * Who opened a page, in a person's words. Someone with the link or the
 * password is never named; a way a later DorkOS Publish adds reads plainly.
 *
 * @param open - One entry of the open log.
 */
export function openerText(open: Pick<PageOpen, 'way' | 'email'>): string {
  switch (open.way) {
    case 'owner':
      return 'You';
    case 'list':
      return open.email ?? 'Someone on its list';
    case 'password':
      return 'Someone with the password';
    case 'link':
      return 'Someone with the link';
    default:
      return 'Someone, in a way this app doesn’t know yet';
  }
}

/**
 * What a person typed, as a list entry: with an `@` it is one address, without
 * one a whole domain. `null` when there is nothing to add.
 *
 * @param text - What they typed.
 */
export function listEntryOf(text: string): PageListAddOutput['added'] | null {
  const value = text.trim().replace(/^@/, '');
  if (!value) return null;
  return { kind: value.includes('@') ? 'address' : 'domain', value };
}

/**
 * What the screen says once someone is on the list. A domain says who that lets in.
 *
 * @param result - `page.list_add`'s answer.
 */
export function addedText(result: Pick<PageListAddOutput, 'added' | 'notice'>): string {
  return result.added.kind === 'domain' || result.notice === 'anyone_at_domain'
    ? `Added. Anyone with email at ${result.added.value} can open it.`
    : `Added. ${result.added.value} can open it.`;
}

/**
 * What the screen says once a new version is saved: shown at once, or saved
 * behind a pinned version.
 *
 * @param result - `page.update`'s answer.
 */
export function updatedText(result: Pick<PageUpdateOutput, 'version' | 'shown' | 'page'>): string {
  return result.shown
    ? `Updated to version ${result.version}.`
    : `Saved version ${result.version}. Version ${result.page.shownVersion} is still shown.`;
}

/**
 * Why this install can't reach DorkOS Publish (§8.4), without the "Check it in
 * Settings" the server adds: there is no key screen in Settings yet.
 */
const UNAVAILABLE: Readonly<Record<string, string>> = {
  no_account: 'Publishing needs a DorkOS Publish account.',
  key_refused: 'Your DorkOS Publish key doesn’t work.',
  key_lacks_ability: 'Your DorkOS Publish key can’t do this.',
  plan_required:
    'Publishing needs an active plan. Get or renew one in DorkOS Cloud. Pages stay up.',
};

/** What the screen says when DorkOS Publish didn't answer or said something unknown. */
export const NO_ANSWER = 'DorkOS Publish didn’t answer. Try again in a minute.';

/**
 * The sentence for a `publishing_unavailable` refusal, or `null` for any other
 * failure.
 *
 * @param error - What the call threw.
 */
export function unavailableText(error: unknown): string | null {
  const reason = unavailableReason(error);
  return reason === null ? null : (UNAVAILABLE[reason] ?? UNAVAILABLE.no_account);
}

/**
 * Which `publishing_unavailable` refusal this is (`no_account`, `plan_required`…),
 * `''` when the server named none, or `null` for any other failure.
 *
 * @param error - What the call threw.
 */
export function unavailableReason(error: unknown): string | null {
  const details = responseErrorDetails(error);
  if (details?.code !== 'publishing_unavailable') return null;
  const body = details.body;
  return body !== null && typeof body === 'object' && 'reason' in body ? String(body.reason) : '';
}

/** What the screen says when all of Published pages, or just this action in it, is Blocked. */
const BLOCKED =
  'This is Blocked under Published pages. Change it in Settings → Permissions, then try again.';

/**
 * Whether a permission a person can change refused this. The server's words for
 * it tell an agent how to ask, so the screen says its own.
 *
 * @param error - What the call threw.
 */
function isBlocked(error: unknown): boolean {
  const details = responseErrorDetails(error);
  const body = details?.body;
  return (
    details?.code === 'forbidden' &&
    body !== null &&
    typeof body === 'object' &&
    'approvable' in body &&
    body.approvable === true
  );
}

/**
 * The sentence for a failed change: why publishing is unavailable, else where
 * to lift a Blocked setting, else the server's own words, else {@link NO_ANSWER}.
 *
 * @param error - What the call threw.
 */
export function refusalText(error: unknown): string {
  const unavailable = unavailableText(error);
  if (unavailable) return unavailable;
  if (isBlocked(error)) return BLOCKED;
  if (responseErrorDetails(error) && error instanceof Error && error.message) return error.message;
  return NO_ANSWER;
}

/** What a share call says when the account's key can't share yet. */
const SHARING_NOT_LIVE = 'Sharing isn’t available for your DorkOS Publish account yet.';

/**
 * The sentence for a failed share change: a key that can't share means sharing
 * isn't live for the account yet; anything else as {@link refusalText}.
 *
 * @param error - What the call threw.
 */
export function shareRefusalText(error: unknown): string {
  const body = responseErrorDetails(error)?.body;
  const reason =
    body !== null && typeof body === 'object' && 'reason' in body ? String(body.reason) : '';
  return reason === 'key_lacks_ability' ? SHARING_NOT_LIVE : refusalText(error);
}

/**
 * Which sign-ins have failed and not come back, from the Inbox's own record.
 *
 * @module entities/notifications/model/use-dead-signins
 */
import { useMemo } from 'react';
import { signinTarget } from '@dorkos/shared/notification-schemas';
import { deadSigninRuntimes, signinsEndedByKey } from '../lib/dead-signins';
import type { NotificationLens } from './notification-cache';
import { useNotifications } from './use-notifications';

/**
 * The Inbox lens this reads: `signin.required` rows and nothing else.
 *
 * Module-level so every render asks for the same lens — the lens is the query
 * key, and its own paged request rather than a sieve over the bell's first page
 * (see `NotificationLens.kinds`), so a busy morning cannot push the one row that
 * matters off the end of a page this hook never scrolls.
 *
 * It reads only the first page (25 rows) and never calls `loadMore`, which
 * bounds this: a runtime whose newest sign-in row has 25 newer sign-in rows
 * above it — more than a dozen full break-and-fix episodes on OTHER runtimes,
 * with none of its own — would fall off the page and stop being drawn. Silence
 * is the right direction to fail in for a row that cannot be dismissed, and the
 * next failing turn on that runtime puts a fresh row back at the top.
 */
const SIGNIN_LENS: NotificationLens = { kinds: ['signin.required'] };

/**
 * Every sign-in that failed and has not recovered, as subject ids
 * (`signinTarget` reads one back). The app banner and the runtime cards both
 * read this: the banner lists every one, a card only the sign-in new chats use.
 */
export function useDeadSignins(): string[] {
  const { notifications } = useNotifications(SIGNIN_LENS);
  return useMemo(() => deadSigninRuntimes(notifications), [notifications]);
}

/**
 * Every sign-in whose warning a saved API key ended, as subject ids. Read beside
 * {@link useDeadSignins} by whatever says an account is back: these are not.
 */
export function useSigninsEndedByKey(): string[] {
  const { notifications } = useNotifications(SIGNIN_LENS);
  return useMemo(() => signinsEndedByKey(notifications), [notifications]);
}

/**
 * Whether new chats on a runtime would hit a failed sign-in.
 *
 * A failure on another account doesn't count: chats that start now don't use
 * it. A failure that names no account is the runtime's only sign-in, so it does.
 *
 * @param runtime - Runtime type id.
 * @param account - The account folder new chats run on, when the runtime has several.
 */
export function useSigninBroken(runtime: string, account: string | undefined): boolean {
  return useDeadSignins()
    .map(signinTarget)
    .some(
      (dead) =>
        dead.runtime === runtime &&
        (dead.accountRoot === undefined || sameFolder(dead.accountRoot, account))
    );
}

/** Settings keeps a folder as it was typed; the failure's has no slash at the end. */
function sameFolder(a: string, b: string | undefined): boolean {
  const bare = (path: string) => path.replace(/[\\/]$/, '');
  return b !== undefined && bare(a) === bare(b);
}

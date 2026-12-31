/**
 * An agent computer's half of a new or changed Claude sign-in (step W20 S4a):
 * its home raises the notice and writes every word. The account folder, its
 * label and any email stay here.
 *
 * @module services/core/record-producer/signin-records
 */
import { recordProducer, THIS_COMPUTER, type Notice } from './record-producer.js';

/** The producer, declared as this module loads so boot's check sees it (R4). */
const report = recordProducer('account-signins', ['notice']);

/** An account's id as a record may carry it. */
const PLAIN_ID = /^[A-Za-z0-9._:-]{1,200}$/u;

/** A sign-in, as the launch check hands it over. */
type Signin = Pick<
  Extract<Notice, { notificationKind: 'account.signin_review' }>,
  'change' | 'orgChanged' | 'fingerprint'
> & { accountRoot: string };

/**
 * The receiver of new and changed sign-ins, on an agent computer.
 *
 * @param accountIdOf - DorkOS's own id for the account a folder is.
 * @param now - The computer's clock.
 * @returns Report one; it throws when it could not be taken, so the next turn says it again.
 */
export function accountSigninsHome(
  accountIdOf: (accountRoot: string) => string,
  now: () => number = Date.now
): (signin: Signin) => void {
  return ({ accountRoot, change, orgChanged, fingerprint }) => {
    const id = accountIdOf(accountRoot);
    report({
      kind: 'notice',
      actor: THIS_COMPUTER,
      at: now(),
      notice: {
        notificationKind: 'account.signin_review',
        accountId: PLAIN_ID.test(id) ? id : null,
        change,
        ...(orgChanged !== undefined ? { orgChanged } : {}),
        fingerprint,
      },
    });
  };
}

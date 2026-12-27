import { showMessageBox } from '../message-box';
import { readNotices, writeNotices } from '../background-notice';

/**
 * Telling the person that their login shell is not answering, in plain words
 * and with one thing to do.
 *
 * Said once per stretch of trouble: the ledger remembers it was said, and a
 * shell that answers clears it, so a shell that never works does not open a
 * dialog at every launch. The app keeps asking while the dialog is open, and an
 * answer closes it: what it says is no longer true.
 *
 * @module main/login-shell/notice
 */

const TRY_AGAIN = 0;
const NOT_NOW = 1;

/** What DorkOS holds back meanwhile, and how to check for an update by hand. */
const HELD_BACK =
  'Until then, DorkOS won’t send usage data or check for updates automatically. ' +
  'You can still choose Check for Updates in the menu.';

/** Closes the warning that is open now, if one is. */
let openWarning: AbortController | null = null;

/** The first time it is said. */
const SILENT = {
  message: 'Agents may not find some tools on this Mac',
  detail:
    'DorkOS couldn’t read your Terminal’s settings. Check that Terminal opens normally, ' +
    `then try again.\n\n${HELD_BACK}`,
};

/** After Try Again did not work, so the button does not seem to do nothing. */
const STILL_SILENT = {
  message: 'DorkOS still can’t read your Terminal’s settings',
  detail:
    'Agents may not find some tools. Check that Terminal opens normally, ' +
    `then try again.\n\n${HELD_BACK}`,
};

/**
 * Say it, and ask the shell again for as long as the person presses Try Again.
 *
 * @param askAgain - Asks the shell once more; answers whether that worked.
 */
export async function tellShellIsSilent(askAgain: () => Promise<boolean>): Promise<void> {
  const notices = readNotices();
  if (notices.loginShellSilent) return;
  // Written before the dialog is answered: quitting over it still counts as told.
  writeNotices({ ...notices, loginShellSilent: true });

  for (let words = SILENT; ; words = STILL_SILENT) {
    openWarning = new AbortController();
    const { response } = await showMessageBox(null, {
      type: 'warning',
      title: 'Some tools are missing',
      ...words,
      buttons: ['Try Again', 'Not Now'],
      defaultId: TRY_AGAIN,
      cancelId: NOT_NOW,
      signal: openWarning.signal,
    });
    openWarning = null;
    if (response !== TRY_AGAIN) return;
    if (await askAgain()) break;
  }

  await showMessageBox(null, {
    type: 'info',
    title: 'Tools found',
    message: 'DorkOS can find your tools now',
    detail: 'Your agents can use them.',
    buttons: ['Done'],
  });
}

/** The shell answered: close the warning, and the next time it goes silent is news again. */
export function forgetShellWasSilent(): void {
  openWarning?.abort();
  const { loginShellSilent, ...rest } = readNotices();
  if (loginShellSilent) writeNotices(rest);
}

/**
 * The update check a person starts from inside the app's own page (the version
 * line in the header menu).
 *
 * It asks the same updater the sidebar card reads, so the message and the card
 * cannot disagree: a version found here is already on its way to the card as
 * status events. Unlike the app menu's "Check for Updates…" it opens no native
 * dialog; the page shows the answer.
 *
 * @module main/updater/in-app-check
 */
import { app } from 'electron';
import { autoUpdater } from 'electron-updater';
import { isReleaseNotReadyError } from './release-not-ready';

/**
 * What an in-app check answers.
 *
 * Re-declared as `DesktopUpdateCheck` in the client's `vite-env.d.ts`, which
 * can't import from here; keep the two in sync by hand.
 */
export type InAppUpdateCheck =
  /** Nothing newer; `version` is the running app. */
  | { outcome: 'up-to-date'; version: string }
  /** A newer version was found and is downloading. */
  | { outcome: 'downloading'; version: string }
  /** A newer version is downloaded and waits for a restart. */
  | { outcome: 'ready'; version: string }
  /** The newest version was tried and did not install. */
  | { outcome: 'install-failed'; version: string }
  /** The newest release has no app files for this computer yet. */
  | { outcome: 'not-ready' }
  /** The check did not finish. */
  | { outcome: 'failed' }
  /** A build that cannot update itself (run from source). */
  | { outcome: 'off' };

/** What the updater already knows when the check starts. */
export interface InAppCheckFacts {
  /** The version downloaded and waiting for a restart, if any. */
  readyVersion: string | null;
  /** The version downloading now, if any. */
  downloadingVersion: string | null;
  /** Whether installing `version` is already known to fail. */
  hasFailedToInstall: (version: string) => boolean;
}

/**
 * Check for an update and answer in one value.
 *
 * A download that is running or already waiting is the answer, so neither
 * starts a new check: checking again over a finished download makes the updater
 * stage the whole app a second time, and a restart pressed meanwhile stalls.
 *
 * @param facts - What the updater already knows.
 */
export async function runInAppCheck(facts: InAppCheckFacts): Promise<InAppUpdateCheck> {
  if (!app.isPackaged) return { outcome: 'off' };
  if (facts.readyVersion) return { outcome: 'ready', version: facts.readyVersion };
  if (facts.downloadingVersion) {
    return { outcome: 'downloading', version: facts.downloadingVersion };
  }

  try {
    const result = await autoUpdater.checkForUpdates();
    if (!result) return { outcome: 'failed' };
    // The `error` listener reports a stopped download; this only marks the
    // rejection as handled.
    result.downloadPromise?.catch(() => undefined);
    if (!result.isUpdateAvailable) return { outcome: 'up-to-date', version: app.getVersion() };
    const { version } = result.updateInfo;
    return {
      outcome: facts.hasFailedToInstall(version) ? 'install-failed' : 'downloading',
      version,
    };
  } catch (err) {
    // The `error` listener has logged it and told the card.
    const notReady = err instanceof Error && isReleaseNotReadyError(err);
    return { outcome: notReady ? 'not-ready' : 'failed' };
  }
}

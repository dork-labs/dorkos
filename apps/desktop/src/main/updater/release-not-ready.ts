/**
 * Telling "the newest release has no app files yet" apart from a real failure.
 *
 * @module main/updater/release-not-ready
 */

/**
 * True when electron-updater failed only because the *newest* GitHub release
 * exists but its update-metadata file (`latest-mac.yml` on macOS, `latest.yml`
 * on Windows) has not been attached yet — the window between `/system-release`
 * publishing the release and `desktop-release.yml` uploading the installers.
 * The GitHub provider throws `Cannot find latest-mac.yml in the latest release
 * artifacts (…): HttpError: 404` for exactly this case.
 *
 * This is not a real failure: there is simply nothing installable yet, so we
 * surface it as "no update available" rather than an error, never showing the
 * user a stack trace for the normal release-in-progress gap. Draft-until-
 * attached in the release workflow closes this window on the happy path; this
 * stays as defense-in-depth for a partial upload, a failed single-platform
 * build, or any other transient not-yet-ready release state.
 *
 * Detection prefers electron-updater's stable error `code`
 * (`ERR_UPDATER_CHANNEL_FILE_NOT_FOUND`, set at the throw site) so it is immune
 * to message-wording changes and can never misfire on a genuine connectivity
 * error that merely mentions "404". The message regex is only a fallback for a
 * provider/version that omits the code.
 *
 * @param err - What the updater reported.
 */
export function isReleaseNotReadyError(err: Error): boolean {
  if ((err as { code?: unknown }).code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND') {
    return true;
  }
  const message = err.message ?? '';
  return /Cannot find .*\.ya?ml in the latest release/i.test(message);
}

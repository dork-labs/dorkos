/**
 * How the copy maker asks the protected-files list (spec `publish-and-share`
 * §5.2, PG6): the same list the native file tools deny
 * (`core/protected-paths`), on each file's real path.
 *
 * The check is handed in at startup (`startup/publishing/publishing-copy.ts`) rather than
 * imported, because one services domain imports another only along a pair the
 * import boundary already holds (`eslint-rules/import-boundary.js`), and this
 * folder adds none. Until a check is handed in, and whenever it throws, every
 * file reads as protected: the copy fails closed.
 *
 * @module services/publishing-copy/protected-check
 */

/**
 * Build the protected-files test for one copy.
 *
 * @param root - The source folder's real path; files at any depth under it are
 *   checked against the agent-folder secret names too.
 * @param dorkHome - The DorkOS data folder.
 * @returns A test that says whether one absolute real path is protected.
 */
export type PublishProtectedCheck = (
  root: string,
  dorkHome: string
) => (realPath: string) => boolean;

let check: PublishProtectedCheck | undefined;

/**
 * Hand the copy maker its protected-files check, or clear it.
 *
 * @param next - The check, or `undefined` to clear it (every file then reads as protected).
 */
export function setPublishProtectedCheck(next: PublishProtectedCheck | undefined): void {
  check = next;
}

/** A test that refuses every path. */
const REFUSE_ALL = (): boolean => true;

/**
 * The protected-files test for one copy. Fails closed: with no check handed
 * in, or a check that throws, the answer is yes.
 *
 * @param root - The source folder's real path.
 * @param dorkHome - The DorkOS data folder.
 */
export function protectedTestFor(root: string, dorkHome: string): (realPath: string) => boolean {
  if (!check) return REFUSE_ALL;
  let test: (realPath: string) => boolean;
  try {
    test = check(root, dorkHome);
  } catch {
    return REFUSE_ALL;
  }
  return (realPath) => {
    try {
      return test(realPath);
    } catch {
      return true;
    }
  };
}

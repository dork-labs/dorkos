/**
 * Hand the copy maker (`services/publishing-copy/`) the protected-files check
 * it asks of every file, which it may not import across the services import
 * boundary: the same list the native file tools deny, on each file's real
 * path, with the source folder counted as an agent's folder so its secret
 * names are refused at any depth.
 *
 * The data folder's rules always hold for this install's real data folder. A
 * caller that names another data folder adds that one's rules; it never
 * replaces the real one's, so a file is protected when either says so.
 *
 * Called once per boot, right after the Claude Code facts: the check reads the
 * account folders they register, and throws (so the copy refuses) until then.
 *
 * @module startup/publishing/publishing-copy
 */
import { protectedPathTest } from '../../services/core/protected-paths/protected-path-check.js';
import { protectedPathRoots } from '../../services/core/protected-paths/protected-path-roots.js';
import { setPublishProtectedCheck } from '../../services/publishing-copy/index.js';

/** Register the copy maker's protected-files check. */
export function registerPublishCopyCheck(): void {
  setPublishProtectedCheck((root, dorkHome) => {
    const roots = protectedPathRoots(root);
    const real = protectedPathTest(roots, 'read');
    if (dorkHome === roots.data) return real;
    const named = protectedPathTest({ ...roots, data: dorkHome }, 'read');
    return (realPath) => real(realPath) || named(realPath);
  });
}

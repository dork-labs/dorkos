/**
 * An open page whose code is older than the server it talks to (DOR-5515).
 *
 * A tab left open across an update keeps running the old app. If the update
 * renamed an API path, the old tab's next change goes to a path that is gone,
 * and the button shows a wrong sentence about what happened. So the server
 * names its version on every `/api` answer ({@link APP_VERSION_HEADER}); the
 * app's window remembers the first one it saw, and sends it with every change
 * ({@link EXPECTED_APP_VERSION_HEADER}). A change that names another version is
 * refused before any route runs, with {@link APP_VERSION_CHANGED_CODE}, and the
 * page reloads instead.
 *
 * @module shared/app-version
 */
import type { ProblemCode } from './problem.js';

/** The response header naming the server's version, on every `/api` answer. */
export const APP_VERSION_HEADER = 'X-DorkOS-Version';

/** The request header a change carries: the server version the page was loaded from. */
export const EXPECTED_APP_VERSION_HEADER = 'X-DorkOS-Expected-Version';

/** The problem code (409) for a change from a page older than the server. */
export const APP_VERSION_CHANGED_CODE = 'app_version_changed' satisfies ProblemCode;

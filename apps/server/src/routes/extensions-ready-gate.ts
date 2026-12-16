/**
 * Hold extension requests until the extension system's first start is done.
 *
 * That start runs behind the open port (`startup/extensions.ts`). Before it is
 * done the manager knows no extension, so the list would read as empty and an
 * app's own API (`/api/ext/:id/*`) as missing. A request under these paths
 * waits for it instead, for a bounded time, then gets the answer it would have
 * had. Past the wait, or after a failed start, it is told to try again: never
 * a wrong "none". Only the timing changes; every check behind it runs as before.
 *
 * @module routes/extensions-ready-gate
 */
import type { Hono, MiddlewareHandler } from 'hono';
import { problem } from '@dorkos/http-kit';
import type { ApiEnv } from '../http/api-chain.js';
import { MEDIA_TICKET_PATH } from '../services/core/auth/gated-paths.js';
import type { ExtensionManager } from '../services/extensions/extension-manager.js';
import {
  EXTENSIONS_READY_WAIT_MS,
  waitForExtensions,
} from '../services/extensions/boot/extension-readiness.js';
import { EXTENSIONS_WAIT_WORDS } from '../services/extensions/http-capabilities/extension-door-words.js';

/**
 * Every path that answers from the extension manager's records: the extension
 * routes and their capability doors, each app's own API and frame, the
 * extension decisions, and which mini apps may read a connected app.
 */
const EXTENSION_READY_PATHS = [
  '/api/extensions',
  '/api/extensions/*',
  '/api/ext/*',
  '/api/extension-frame',
  '/api/extension-frame/*',
  '/api/extension-decisions',
  '/api/extension-decisions/*',
  '/api/connectors/mini-app-access',
  '/api/connectors/mini-app-access/*',
] as const;

/** How soon a request told to try again should. */
const RETRY_AFTER_MS = 5_000;

/**
 * The gate: waits for the first start, then lets the request through.
 *
 * @param manager - The extension manager.
 * @param waitMs - The longest a request waits; tests shorten it.
 * @internal Exported for testing.
 */
export function extensionsReadyGate(
  manager: ExtensionManager,
  waitMs: number = EXTENSIONS_READY_WAIT_MS
): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    // A media ticket's bytes go to a `<video>` that sends no credentials (the
    // sign-in exemption's exact ticket shape), and a ticket is minted only by a
    // request this gate already let through: never held.
    if (MEDIA_TICKET_PATH.test(c.req.path)) return next();
    const state = await waitForExtensions(manager, waitMs);
    if (state === 'ready') return next();
    return problem(c, 'temporarily_unavailable', {
      detail: EXTENSIONS_WAIT_WORDS[state],
      ...(state === 'starting' ? { retryAfterMs: RETRY_AFTER_MS } : {}),
    });
  };
}

/**
 * Put the gate in front of every {@link EXTENSION_READY_PATHS} path. Call it
 * before the capability mount, which serves `GET /api/extensions` and the
 * other extension doors.
 *
 * @param app - The API app.
 * @param manager - The extension manager.
 */
export function holdUntilExtensionsReady(app: Hono<ApiEnv>, manager: ExtensionManager): void {
  const gate = extensionsReadyGate(manager);
  for (const path of EXTENSION_READY_PATHS) app.use(path, gate);
}

/**
 * Extension routes that stay by hand: serving a bundle, and the group's rooms, start-work and
 * forward routes, each in its own file.
 *
 * Everything else on `/api/extensions` is a capability the mount serves
 * (`services/extensions/http-capabilities/`, DOR-4978): the person's switches behind the person
 * bar ({@link module:routes/extensions-person-bar}, DOR-1507), and one mini app's data, secrets
 * and settings, bound to the mini app its path names
 * ({@link module:routes/extension-write-binding}, DOR-3066).
 *
 * @module routes/extensions
 */
import { Hono, type Context } from 'hono';
import type { ExtensionManager } from '../services/extensions/extension-manager.js';
import { logger } from '../lib/logger.js';
import { eventFanOut } from '../services/core/event-fan-out.js';
import { noteStepUpRisksBeforeServing } from '../services/extensions/step-up/step-up-extension-risk.js';
import type { ApiEnv } from '../http/api-chain.js';
import { problem } from '@dorkos/http-kit';
import { registerExtensionStartWorkRoute } from './extensions-start-work.js';
import { registerExtensionRoomRoutes } from './extensions-rooms.js';
import { liveForwardDeps, registerExtensionForwardRoutes } from './extensions-forward.js';
import type { PersonForwardDeps } from '../services/extensions/forward/person-forward.js';
import { SAFE_EXT_ID } from '../services/extensions/http-capabilities/extension-door-words.js';

/**
 * Tell every reader of `GET /api/events` that extensions were reloaded, as
 * `extension_reloaded`. Only call this after at least one extension has
 * compiled successfully.
 *
 * @param extensionIds - IDs of the extensions that were reloaded
 */
export function broadcastExtensionReloaded(extensionIds: string[]): void {
  eventFanOut.broadcast('extension_reloaded', {
    type: 'extension_reloaded',
    extensionIds,
    timestamp: Date.now(),
  });
}

/** What the `/api/extensions` routes read. */
export interface ExtensionsRouterDeps {
  /** The extension manager, for lifecycle operations. */
  manager: ExtensionManager;
  /** Mesh, when it is running: the agent a mini app forwards to (DOR-3325). */
  mesh?: PersonForwardDeps['mesh'];
}

/** The answer for an id outside {@link SAFE_EXT_ID}. */
const invalidId = (c: Context<ApiEnv>) =>
  problem(c, 'invalid_request', { detail: 'Use an extension id in lowercase, like my-extension.' });

/** A server fault, said in a sentence: what failed, and to try again. */
const failed = (c: Context<ApiEnv>, what: string) =>
  problem(c, 'internal_error', { detail: `Couldn’t ${what}. Try again.` });

/**
 * Create the `/api/extensions` routes.
 *
 * @param deps - See {@link ExtensionsRouterDeps}.
 * @returns The routes, for `app.route('/api/extensions', …)`.
 */
export function createExtensionsRoutes(deps: ExtensionsRouterDeps): Hono<ApiEnv> {
  const { manager: extensionManager } = deps;
  const router = new Hono<ApiEnv>();

  // GET /api/extensions is `extensions.list` on the capability mount (DOR-4978).

  // PUT and DELETE /api/extensions/:id/enabled are `extensions.enable_extension` and
  // `extensions.disable_extension` on the capability mount (DOR-4978).

  // PUT and DELETE /api/extensions/:id/run-approval and POST /api/extensions/approve-set are
  // `extensions.approve_run`, `extensions.revoke_run_approval` and `extensions.approve_set` there too.

  // POST /api/extensions/:id/init-server is `extensions.init_server` on the capability mount
  // (DOR-4978).

  // POST /api/extensions/rescans and /cwd-changed are `extensions.rescan` and
  // `extensions.follow_folder` on the capability mount (DOR-4978).

  // GET /api/extensions/:id/bundle -- Serve compiled JS bundle
  router.get('/:id/bundle', async (c) => {
    const id = c.req.param('id');
    try {
      if (!SAFE_EXT_ID.test(id)) return invalidId(c);
      const bundle = await extensionManager.readBundle(id);
      if (!bundle)
        return problem(c, 'not_found', { detail: `${id} has no app to load. Reload extensions.` });
      // Code is entering a page: note its risk first, so a later clear is
      // remembered against every browser that loaded it (Security, M1 on
      // #3401). A reading that could not be kept serves nothing (DOR-4906).
      if (!noteStepUpRisksBeforeServing(id)) {
        return problem(c, 'temporarily_unavailable', {
          detail: 'Couldn’t load the extension. Try again.',
        });
      }
      return c.body(bundle, 200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
      });
    } catch (err) {
      logger.error(`[Extensions] Failed to serve bundle for ${id}`, err);
      return failed(c, 'load the extension');
    }
  });

  // One mini app's data, secrets, settings, screen data and decision answers are on the capability
  // mount too (`services/extensions/http-capabilities/`, DOR-4978).

  registerExtensionStartWorkRoute(router, extensionManager, SAFE_EXT_ID);
  registerExtensionRoomRoutes(router, extensionManager, SAFE_EXT_ID);
  registerExtensionForwardRoutes(router, extensionManager, SAFE_EXT_ID, liveForwardDeps(deps.mesh));
  return router;
}

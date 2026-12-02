/**
 * Name this server's version on every `/api` answer, and refuse a change sent
 * from a page older than it (DOR-5515, `@dorkos/shared/app-version`).
 *
 * A browser tab left open across an update keeps running the old app. Its
 * window sends, with every change, the version it first heard from this
 * server; one that names another version is answered `409
 * app_version_changed` here, before any route runs, so a path the update
 * renamed never answers a misleading `404` and nothing happens twice. A change
 * with no such header (a program, an agent, a page from before this rule) goes
 * on as before.
 *
 * Asked after the `Host` guard and the network level (`http/api-chain.ts`), so a
 * caller those refuse learns nothing here.
 *
 * @module middleware/app-version
 */
import type { MiddlewareHandler } from 'hono';
import { problem, underMount } from '@dorkos/http-kit';
import {
  APP_VERSION_CHANGED_CODE,
  APP_VERSION_HEADER,
  EXPECTED_APP_VERSION_HEADER,
} from '@dorkos/shared/app-version';
import type { ApiEnv } from '../http/api-chain.js';

/** Methods that change nothing, never refused for the page's age. */
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Build the step for one server version.
 *
 * @param version - This server's version (`lib/version.ts`).
 */
export function appVersionStep(version: string): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    if (!underMount(c.req.path, '/api')) return next();
    // On the raw Node response too: an event stream or an extension router
    // writes that itself and never builds a `Response`.
    c.env.outgoing.setHeader(APP_VERSION_HEADER, version);
    const expected = c.req.header(EXPECTED_APP_VERSION_HEADER);
    if (expected !== undefined && expected !== version && !READ_METHODS.has(c.req.method)) {
      return problem(c, APP_VERSION_CHANGED_CODE);
    }
    await next();
    // After the route, so a `Response` a route built itself (Better Auth's)
    // carries it as well. Some arrive with immutable headers: copy those.
    if (c.res.headers.get(APP_VERSION_HEADER) === version) return;
    try {
      c.res.headers.set(APP_VERSION_HEADER, version);
    } catch {
      c.res = new Response(c.res.body, c.res);
      c.res.headers.set(APP_VERSION_HEADER, version);
    }
  };
}

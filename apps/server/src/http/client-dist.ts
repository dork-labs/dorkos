/**
 * Where the client build is, for the one server that serves it.
 *
 * Production serves a build by default (`http/client-files.ts`). Development
 * leaves the app to Vite unless CLIENT_DIST_PATH explicitly names a build,
 * as the desktop preview does. Read by the front door, which serves the build, and by the
 * sign-in callbacks, which decide whether the app can show their landing page
 * (`http/sign-in-landing-response.ts`).
 *
 * @module http/client-dist
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from '../env.js';
import { serverRolePolicy } from '../startup/compose/role-policy.js';

/** Where the client build is when nothing names it: beside this package, from source or dist. */
const DEFAULT_CLIENT_DIST = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../client/dist'
);

/**
 * The client build this server serves, or `undefined` when it serves none:
 * in ordinary development, and always on an agent computer, which no person browses
 * (DOR-2940), so neither the app page nor its assets are served there.
 */
export function clientDistPath(): string | undefined {
  if (serverRolePolicy().isAgentComputer) return undefined;
  return env.CLIENT_DIST_PATH ?? (env.NODE_ENV === 'production' ? DEFAULT_CLIENT_DIST : undefined);
}

/**
 * Whether a server has a client build to serve. A headless install
 * can run without one, and then a page in the app is a 404.
 *
 * @param distPath - The build directory {@link clientDistPath} named.
 */
export function clientBuildPresent(distPath: string): boolean {
  return existsSync(path.join(distPath, 'index.html'));
}

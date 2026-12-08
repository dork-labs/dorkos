/**
 * Every route the space server serves is filed under one isolation class in
 * `route-classes.json`, and the class decides what an A caller aimed at B or C may get back. A
 * route nobody has filed fails `route-classes.test.ts`, so a new route cannot skip the census.
 *
 * Most classes allow nothing: no B or C data in the answer, no B or C row changed, and no 2xx on a
 * call aimed at B or C. The few by-design exceptions were ruled on by Security (Dec 7) and each
 * allows exactly what its description says.
 */
import { readFileSync } from 'node:fs';
import type { Hono } from 'hono';
import { composeCensusApp } from '../promises/route-census.js';

/** The isolation classes and what each allows. */
export const ISOLATION_CLASSES = {
  space:
    "A space's own content and settings, scoped by the space in the path. An A caller aimed at B or C gets nothing.",
  account:
    "The caller's own account, with no space in the path. Another account's ids get nothing.",
  host: 'Host operator only. No caller in a space is an operator, so every call is refused.',
  'public-space-info':
    "A space's public card (name, description, sign-in options, whether it is open), by its id or short name. It may answer for B or C and show their name; it changes nothing.",
  'secret-holder':
    'Works only with a secret B or C handed out (an invite token, a pairing verifier, a claim token). It may answer and act for whoever holds that secret, and for nobody else.',
  'open-request':
    'Anyone may ask to pair an app with a space; a member must still approve it. It may add a pending request to B or C and nothing else.',
  page: 'A web page. It shows no space data before its own API call does.',
  'server-info':
    "Describes the server itself, the same for every space and every caller (its feature list, the host's terms links). No space data.",
  health: 'Liveness and readiness, with no space data.',
  'user-content': 'A signed download link; the signature is the secret.',
  mount: 'Middleware and refusals that answer nothing of their own (limits, guards, a 404).',
  'auth-handler':
    "The sign-in library's catch-all. The census calls each route it answers (read from the library itself) as an account route.",
} as const;

/** One isolation class. */
export type IsolationClass = keyof typeof ISOLATION_CLASSES;

/** Tables a by-design class may change in B or C when it answers. */
export const ALLOWED_CHANGES: Partial<Record<IsolationClass, RegExp>> = {
  // Preflight adds a pending admission; cancel and poll move the pairing the verifier owns.
  'secret-holder': /^(ref:)?(pending_admissions|connection_pairings)$/u,
  'open-request': /^(ref:)?connection_pairings$/u,
};

interface ClassFile {
  routes: Record<string, IsolationClass>;
}

/** The filed class of every route, keyed `METHOD /path` as Hono's table lists it. */
export function routeClasses(): Record<string, IsolationClass> {
  const file = JSON.parse(
    readFileSync(new URL('./route-classes.json', import.meta.url), 'utf8')
  ) as ClassFile;
  return file.routes;
}

/** The distinct `METHOD /path` pairs a composed app serves. */
export function servedRoutes(app: Hono): string[] {
  return [...new Set(app.routes.map((route) => `${route.method} ${route.path}`))].sort();
}

/** The routes a production server serves (no test-only routes), read from its own table. */
export async function productionRoutes(): Promise<string[]> {
  const { app, pool } = composeCensusApp(false);
  try {
    return servedRoutes(app);
  } finally {
    await pool.end();
  }
}

/** Every route served but not filed, filed but not served, or filed under no known class. */
export function classProblems(served: readonly string[], filed: Record<string, string>): string[] {
  const problems: string[] = [];
  const known = new Set(Object.keys(ISOLATION_CLASSES));
  for (const route of served) if (!(route in filed)) problems.push(`not filed: ${route}`);
  for (const [route, cls] of Object.entries(filed)) {
    if (!served.includes(route)) problems.push(`filed but not served: ${route}`);
    if (!known.has(cls)) problems.push(`unknown class "${cls}": ${route}`);
  }
  return problems.sort();
}

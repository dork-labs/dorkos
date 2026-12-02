/**
 * The routes the API document leaves out on purpose (DOR-4978): the hand-route
 * allowlist entries that carry `keptOut`. `undocumented-route` skips them, and
 * the check fails outright, whatever the baseline holds, when one is
 * documented after all, matches no served route, or names a category other
 * than its entry's.
 *
 * Only api-lint reads `keptOut`. It changes what the API document and its
 * census expect, and nothing the server does: not the session gate, a gate
 * exemption, a rate limit or which tools an agent sees (Security's condition;
 * `apps/server/src/http/__tests__/kept-out-census.test.ts` holds it).
 *
 * @module scripts/api-lint/kept-out
 */
import {
  KEPT_OUT_CATEGORIES,
  type HandRouteAllowlistEntry,
} from '../../apps/server/src/http/hand-routes/allowlist.ts';
import {
  erasedPath,
  normalisePath,
  operations,
  type CensusRoute,
  type OpenApiDocument,
} from './document.ts';
import { servedRoutes } from './rules.ts';

/** What the check reads from one allowlist entry. */
export type KeptOutEntry = Pick<
  HandRouteAllowlistEntry,
  'method' | 'path' | 'category' | 'keptOut'
>;

/** One route as `METHOD /path`, its parameter names erased, so spellings compare equal. */
function routeKey(method: string, path: string): string {
  return `${method.toUpperCase()} ${erasedPath(normalisePath(path))}`;
}

/** `METHOD /path` in the allowlist's own spelling, for a message. */
function entryLabel(entry: KeptOutEntry): string {
  return `${entry.method} ${entry.path}`;
}

/**
 * The routes the API document leaves out, as erased `METHOD /path` keys.
 *
 * @param allowlist - The hand-route allowlist.
 */
export function keptOutKeys(allowlist: readonly KeptOutEntry[]): Set<string> {
  return new Set(
    allowlist.filter((entry) => entry.keptOut).map((entry) => routeKey(entry.method, entry.path))
  );
}

/**
 * What is wrong with the kept-out entries, one line each: a route the document
 * describes after all, a flag on a route nobody serves, or a flag that is not
 * its entry's own category (one of `KEPT_OUT_CATEGORIES`).
 *
 * @param doc - The OpenAPI document, internal part merged in.
 * @param census - The route census.
 * @param allowlist - The hand-route allowlist.
 */
export function keptOutProblems(
  doc: OpenApiDocument,
  census: readonly CensusRoute[],
  allowlist: readonly KeptOutEntry[]
): string[] {
  const documented = new Set(operations(doc).map((o) => routeKey(o.method, o.path)));
  const served = new Set(servedRoutes(census).map((route) => routeKey(route.method, route.path)));
  const categories: readonly string[] = KEPT_OUT_CATEGORIES;
  const problems: string[] = [];
  for (const entry of allowlist) {
    if (!entry.keptOut) continue;
    const key = routeKey(entry.method, entry.path);
    if (!categories.includes(entry.keptOut)) {
      problems.push(
        `${entryLabel(entry)}: keptOut '${entry.keptOut}' is not one of ${KEPT_OUT_CATEGORIES.join(', ')}.`
      );
    } else if (entry.keptOut !== entry.category) {
      problems.push(
        `${entryLabel(entry)}: keptOut is '${entry.keptOut}', not its own category '${entry.category}'.`
      );
    }
    if (!served.has(key)) {
      problems.push(
        `${entryLabel(entry)}: kept out of the API document, but no served route matches. Drop the entry or its keptOut.`
      );
    }
    if (documented.has(key)) {
      problems.push(
        `${entryLabel(entry)}: kept out of the API document, but documented. Remove the operation, or drop keptOut.`
      );
    }
  }
  return problems;
}

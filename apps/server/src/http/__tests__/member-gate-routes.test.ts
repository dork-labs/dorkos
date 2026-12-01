/**
 * The census of hand routes that call the member gate's helper (spec `member-checks`
 * §7.5, V24): every route that calls `memberGateForRoute` names itself, and each name
 * must be on item 1's pending list (`http/hand-routes/pending.json`), or on the
 * permanent hand-route allowlist (`http/hand-routes/allowlist.ts`: the capability
 * catalog stays a hand route by A1 ruling R14, and keeps its member view). As item 1
 * converts a route, its call moves into the registry and leaves this list; a route
 * that is already a capability, or a new route, may not call the helper.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { HAND_ROUTE_ALLOWLIST } from '../hand-routes/allowlist.js';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PENDING = new Set(
  (
    JSON.parse(readFileSync(path.join(SRC, 'http/hand-routes/pending.json'), 'utf-8')) as {
      routes: string[];
    }
  ).routes
);
/** The routes that stay hand routes for good, `METHOD /path` as the pending list writes them. */
const ALLOWLISTED = new Set(
  HAND_ROUTE_ALLOWLIST.map(({ method, path: route }) => `${method} ${route}`)
);

/** Every non-test `.ts` file under `src/`. */
function sources(dir = SRC): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(full);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts') ? [full] : [];
  });
}

/** A call of the helper, with the route it names (or `null` when the name is not a literal). */
const CALL =
  /(?:memberGateForRoute|memberListFilterForRoute)\(\s*[^,]+,\s*(?:'([^']*)'|"([^"]*)"|([^,)]+))/gu;

/**
 * What is wrong with the calls in `files`: a call that does not name its route as a
 * literal, or names a route not on the pending list.
 */
function censusProblems(files: ReadonlyMap<string, string>): string[] {
  const problems: string[] = [];
  for (const [file, text] of files) {
    if (file.endsWith('http/member-gate.ts')) continue;
    for (const match of text.matchAll(CALL)) {
      const route = match[1] ?? match[2];
      if (route === undefined) problems.push(`${file}: names its route with ${match[3]!.trim()}`);
      else if (!PENDING.has(route) && !ALLOWLISTED.has(route)) {
        problems.push(`${file}: ${route} is not a pending hand route`);
      }
    }
  }
  return problems;
}

describe('the member gate helper census (V24)', () => {
  it('every route that calls the helper is a pending hand route, named as a literal', () => {
    // Purpose: fails if a capability, or a route item 1 already moved, still called the helper.
    const files = new Map(
      sources().map((file) => [path.relative(SRC, file), readFileSync(file, 'utf-8')])
    );
    expect(files.size).toBeGreaterThan(100);
    expect(censusProblems(files)).toEqual([]);
  });

  it('fails for a route that is not on the pending list, and for an unnamed one', () => {
    // Purpose: fails if the census could pass a route it should refuse.
    const pending = [...PENDING][0]!;
    const fixture = new Map([
      [
        'routes/example.ts',
        [
          `memberGateForRoute(c, '${pending}', { id: 'a.b', tier: 'observe', area: null });`,
          "memberGateForRoute(c, 'GET /api/not-a-pending-route', { id: 'a.b', tier: 'act', area: 'rooms' });",
          'memberGateForRoute(c, routeName, ACTION);',
        ].join('\n'),
      ],
    ]);
    expect(censusProblems(fixture)).toEqual([
      'routes/example.ts: GET /api/not-a-pending-route is not a pending hand route',
      'routes/example.ts: names its route with routeName',
    ]);
  });
});

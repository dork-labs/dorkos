import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { HAND_ROUTE_ALLOWLIST } from '../../apps/server/src/http/hand-routes/allowlist.ts';
import { isBlocking, keptOutFindings } from '../api-lint/check-api-lint.ts';
import { parseCensus, parseSpec, type OpenApiDocument } from '../api-lint/document.ts';
import { keptOutKeys, keptOutProblems, type KeptOutEntry } from '../api-lint/kept-out.ts';
import { undocumentedRouteItems } from '../api-lint/rules.ts';
import {
  INTERNAL_PART_PATH,
  PUBLISHED_DOCUMENT_PATH,
  mergeInternalPart,
} from '../../packages/api-client/scripts/api-document.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CENSUS_PATH = 'apps/server/src/http/__tests__/route-census.baseline.json';

/** A document whose every path answers one plain GET or POST. */
function doc(...routes: string[]): OpenApiDocument {
  const paths: OpenApiDocument['paths'] = {};
  for (const route of routes) {
    const [method, path] = route.split(' ') as [string, string];
    paths[path] = { ...paths[path], [method.toLowerCase()]: { operationId: route, responses: {} } };
  }
  return { paths, components: { schemas: {} } };
}

function census(...routes: string[]) {
  return parseCensus(JSON.stringify({ routes }), 'census');
}

const page = (path: string): KeptOutEntry => ({
  method: 'GET',
  path,
  category: 'html-page',
  keptOut: 'html-page',
});

describe('undocumented-route and kept-out routes', () => {
  it('skips a served route kept out on purpose, and still counts the rest', () => {
    const c = census('GET /api/pages/:token', 'GET /api/pages/:token/:splat{.+}', 'GET /api/x');
    const keys = keptOutKeys([page('/api/pages/:token'), page('/api/pages/:token/:splat{.+}')]);
    expect(undocumentedRouteItems(doc(), c, keys)).toEqual({ x: ['GET /api/x'] });
  });

  it('counts an allowlisted route that is not kept out', () => {
    const entry: KeptOutEntry = { method: 'GET', path: '/api/files/raw', category: 'bytes' };
    expect(keptOutKeys([entry]).size).toBe(0);
    expect(
      undocumentedRouteItems(doc(), census('GET /api/files/raw'), keptOutKeys([entry]))
    ).toEqual({ files: ['GET /api/files/raw'] });
  });

  it('fails a kept-out route that is also documented, whatever its parameter names', () => {
    const d = doc('GET /api/pages/{id}');
    expect(
      keptOutProblems(d, census('GET /api/pages/:token'), [page('/api/pages/:token')])
    ).toEqual([
      'GET /api/pages/:token: kept out of the API document, but documented. Remove the operation, or drop keptOut.',
    ]);
  });

  it('fails a kept-out flag on a route nobody serves, or one the rule never judges', () => {
    const wildcard: KeptOutEntry = { ...page('/api/docs/*'), method: 'ALL' };
    expect(
      keptOutProblems(doc(), census('ALL /api/docs/*'), [page('/api/gone'), wildcard])
    ).toEqual([
      'GET /api/gone: kept out of the API document, but no served route matches. Drop the entry or its keptOut.',
      'ALL /api/docs/*: kept out of the API document, but no served route matches. Drop the entry or its keptOut.',
    ]);
  });

  it("fails a kept-out flag outside the four categories, or not its entry's own", () => {
    const mismatch = { ...page('/api/files/raw'), category: 'bytes' } as KeptOutEntry;
    const bytes = { ...mismatch, keptOut: 'bytes' } as unknown as KeptOutEntry;
    const c = census('GET /api/files/raw');
    expect(keptOutProblems(doc(), c, [mismatch, bytes])).toEqual([
      "GET /api/files/raw: keptOut is 'html-page', not its own category 'bytes'.",
      "GET /api/files/raw: keptOut 'bytes' is not one of html-page, callback, health-docs, sign-in-handshake.",
    ]);
  });

  it('makes every kept-out problem a blocking finding, whatever the baseline holds', () => {
    const [finding] = keptOutFindings(['GET /api/gone: no served route matches.']);
    expect(finding).toMatchObject({ kind: 'kept-out', rule: 'undocumented-route' });
    expect(isBlocking(finding!, true)).toBe(true);
  });
});

describe('the repo', () => {
  it('documents no kept-out route, and keeps out only served ones', () => {
    const read = (path: string) => parseSpec(readFileSync(join(ROOT, path), 'utf8'), path);
    const d = mergeInternalPart(read(PUBLISHED_DOCUMENT_PATH), read(INTERNAL_PART_PATH));
    const c = parseCensus(readFileSync(join(ROOT, CENSUS_PATH), 'utf8'), CENSUS_PATH);
    expect(keptOutKeys(HAND_ROUTE_ALLOWLIST).size).toBeGreaterThan(0);
    expect(keptOutProblems(d, c, HAND_ROUTE_ALLOWLIST)).toEqual([]);
  });
});

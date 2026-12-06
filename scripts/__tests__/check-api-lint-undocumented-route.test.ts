import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { HAND_ROUTE_ALLOWLIST } from '../../apps/server/src/http/hand-routes/allowlist.ts';
import { BASELINE_PATH, readBaseline } from '../api-lint/baseline-file.ts';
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
const CLI = join(ROOT, 'scripts', 'api-lint', 'check-api-lint.ts');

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

describe('undocumented-route on the command line: one finding per route, no baseline', () => {
  const repo = mkdtempSync(join(tmpdir(), 'api-lint-undocumented-'));
  afterAll(() => rmSync(repo, { recursive: true, force: true }));
  spawnSync('git', ['init', '-q'], { cwd: repo });
  mkdirSync(join(repo, dirname(BASELINE_PATH)), { recursive: true });
  const spec = join(repo, 'openapi.json');
  const routes = join(repo, 'census.json');
  const keptOut = HAND_ROUTE_ALLOWLIST.find((entry) => entry.keptOut && entry.method === 'GET');
  const run = (served: string[], ...args: string[]) => {
    writeFileSync(spec, JSON.stringify(doc('GET /api/x')));
    writeFileSync(routes, JSON.stringify({ routes: ['GET /api/x', ...served] }));
    const argv = [CLI, '--root', repo, '--spec', spec, '--census', routes, ...args];
    return spawnSync(process.execPath, argv, { encoding: 'utf8' });
  };
  const baseline = () => readFileSync(join(repo, BASELINE_PATH), 'utf8');

  it('fails an undocumented route even with --init, and writes no entry for it', () => {
    const result = run(['GET /api/y'], '--init');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('undocumented-route: GET /api/y is served but not documented.');
    expect(JSON.parse(baseline()).rules).not.toHaveProperty('undocumented-route');
    expect(run(['GET /api/y']).status).toBe(1);
    expect(run(['GET /api/y'], '--update').status).toBe(1);
  });

  it('passes a route the allowlist keeps out of the document', () => {
    expect(keptOut).toBeDefined();
    expect(run([`GET ${keptOut!.path}`], '--init').status).toBe(0);
    expect(run([`GET ${keptOut!.path}`]).status).toBe(0);
  });

  it('cannot read a baseline that parks an undocumented route', () => {
    const parked = JSON.stringify({ rules: { 'undocumented-route': { y: 1 } } });
    expect(() => readBaseline(parked, 'b.json')).toThrow(/has no baseline/);
    expect(readBaseline(JSON.stringify({ rules: { 'undocumented-route': {} } }), 'b')).toEqual({
      'undocumented-route': {},
    });
  });
});

describe('the repo', () => {
  it('documents every served route but the kept-out ones, and keeps out only served ones', () => {
    const read = (path: string) => parseSpec(readFileSync(join(ROOT, path), 'utf8'), path);
    const d = mergeInternalPart(read(PUBLISHED_DOCUMENT_PATH), read(INTERNAL_PART_PATH));
    const c = parseCensus(readFileSync(join(ROOT, CENSUS_PATH), 'utf8'), CENSUS_PATH);
    expect(keptOutKeys(HAND_ROUTE_ALLOWLIST).size).toBeGreaterThan(0);
    expect(keptOutProblems(d, c, HAND_ROUTE_ALLOWLIST)).toEqual([]);
    expect(undocumentedRouteItems(d, c, keptOutKeys(HAND_ROUTE_ALLOWLIST))).toEqual({});
  });
});

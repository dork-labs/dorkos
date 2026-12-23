/**
 * The routes the API document leaves out on purpose (`keptOut` on the hand-route
 * allowlist, DOR-4978), and Security's condition on them (t2d): `keptOut` changes
 * only the API document and its census. It never touches the session gate, a gate
 * exemption, a rate limit or which tools an agent sees.
 *
 * Two holds:
 * - every kept-out route is pinned here with its category and its one-line reason,
 *   so adding one, dropping one or rewording one shows in review;
 * - only api-lint reads `keptOut`. A reader has to import the allowlist, and no
 *   server source imports it: outside tests, only `scripts/api-lint` does. So nothing
 *   the server runs can act on the flag. (The word `keptOut` alone proves nothing:
 *   account moves use it for another thing, so this counts imports instead.)
 *
 * @vitest-environment node
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { HAND_ROUTE_ALLOWLIST, KEPT_OUT_CATEGORIES } from '../hand-routes/allowlist.js';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT = path.resolve(SRC, '..', '..', '..');
const ALLOWLIST = 'http/hand-routes/allowlist.ts';

/** Every kept-out route: `METHOD /path` to `category: reason`. Security reads each change. */
const KEPT_OUT: Readonly<Record<string, string>> = {
  'GET /api/agents/mcp-oauth/callback': "callback: An MCP server's OAuth redirect.",
  'GET /api/runtimes/opencode/openrouter/oauth/callback': "callback: OpenRouter's OAuth redirect.",
  'POST /api/connectors/webhooks/:providerInstanceId':
    "callback: A connected service's signed webhook.",
  'POST /api/relay/webhooks/:adapterId': "callback: A chat connection's webhook.",
  'POST /api/desktop/sign-in':
    "sign-in-handshake: The desktop app's sign-in, which sets the cookie.",
  'POST /api/network-sign-in/start':
    'sign-in-handshake: Signing in from your network, before the session gate.',
  'POST /api/network-sign-in/finish':
    'sign-in-handshake: Sets the cookie of a sign-in from your network.',
  'POST /api/owner-sign-in/passkey/options':
    "sign-in-handshake: The owner's passkey sign-in, before the gate.",
  'POST /api/owner-sign-in/passkey/finish':
    "sign-in-handshake: Sets the owner's passkey sign-in cookie.",
  'POST /api/extension-frame/caller-token':
    "sign-in-handshake: One frame's caller token, minted only for a person's window.",
  'GET /api/connectors/mini-app-access/page': "html-page: The mini app access page's HTML.",
  'GET /api/connectors/mini-app-access/page.css':
    "html-page: The mini app access page's stylesheet.",
  'GET /api/connectors/mini-app-access/page.js': "html-page: The mini app access page's script.",
  'GET /api/extension-frame': "html-page: The empty, sandboxed document an app's screens run in.",
  'GET /api/workbench/serve/:token': 'html-page: A served workbench page.',
  'GET /api/workbench/serve/:token/:splat{.+}': "html-page: A served workbench page's files.",
  'GET /api/page-views/:token': "html-page: A fresh copy of the owner's own published page.",
  'GET /api/page-views/:token/:splat{.+}': "html-page: The files of the owner's own page copy.",
  'GET /api/openapi.json': 'health-docs: The OpenAPI document itself.',
};

/** An import of the allowlist module, in any spelling. */
const IMPORTS_ALLOWLIST = /from\s+['"][^'"]*hand-routes\/allowlist(?:\.js|\.ts)?['"]/;

/** The names the allowlist gives the categories and their type. */
const CATEGORY_NAMES = /\b(?:KEPT_OUT_CATEGORIES|KeptOutCategory)\b/;

/** A test file, which never runs in the server. */
const TEST_FILE = /(?:^|\/)__tests__\/|\.(?:test|spec)\.[cm]?[jt]sx?$/;

/** Every non-test `.ts` file under `src/`, relative to it. */
function sources(dir = SRC): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(full);
    const isSource = entry.name.endsWith('.ts') && !/\.(test|spec|d)\.ts$/.test(entry.name);
    return isSource ? [path.relative(SRC, full)] : [];
  });
}

describe('kept-out census', () => {
  it('pins every kept-out route with its category and its one-line reason', () => {
    const keptOut = HAND_ROUTE_ALLOWLIST.filter((entry) => entry.keptOut);
    expect(
      Object.fromEntries(
        keptOut.map((entry) => [
          `${entry.method} ${entry.path}`,
          `${entry.keptOut}: ${entry.reason}`,
        ])
      )
    ).toEqual(KEPT_OUT);
    for (const entry of keptOut) expect(entry.keptOut, entry.path).toBe(entry.category);
    expect([...KEPT_OUT_CATEGORIES]).toEqual([
      'html-page',
      'callback',
      'health-docs',
      'sign-in-handshake',
    ]);
  });

  it('has no server source import the allowlist, so nothing the server runs reads keptOut', () => {
    const files = sources();
    expect(files.length).toBeGreaterThan(500);
    const read = (file: string) => readFileSync(path.join(SRC, file), 'utf8');
    expect(files.filter((file) => IMPORTS_ALLOWLIST.test(read(file)))).toEqual([]);
    expect(files.filter((file) => CATEGORY_NAMES.test(read(file)))).toEqual([ALLOWLIST]);
  });

  it('is imported outside tests only by api-lint, anywhere in the repo', () => {
    const mentions = execFileSync(
      'git',
      [
        'grep',
        '-l',
        '--untracked',
        '-F',
        'hand-routes/allowlist',
        '--',
        '*.ts',
        '*.tsx',
        '*.mjs',
        '*.js',
      ],
      { cwd: ROOT, encoding: 'utf8' }
    );
    const importers = mentions
      .split('\n')
      .filter(
        (file) => file && IMPORTS_ALLOWLIST.test(readFileSync(path.join(ROOT, file), 'utf8'))
      );
    // Proves the search ran: this file imports it.
    expect(importers).toContain('apps/server/src/http/__tests__/kept-out-census.test.ts');
    expect(importers.filter((file) => !TEST_FILE.test(file)).sort()).toEqual([
      'scripts/api-lint/check-api-lint.ts',
      'scripts/api-lint/kept-out.ts',
    ]);
  });
});

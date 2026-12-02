/**
 * Contract (DOR-4982, A5, the second set): the old verb paths for signing out
 * everywhere else and finishing an approvals passkey are gone. Each answers
 * the API's own 404 on the fully composed server with the app's pages served,
 * so neither falls through to the page fallback, a catch-all or a proxy with
 * weaker gates.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';
import { problemBody } from '@dorkos/http-kit';

import { contractSuite, SERVER_ORIGIN, type ContractCase } from './harness.js';

const dist = mkdtempSync(path.join(tmpdir(), 'dorkos-contract-renamed-nouns-'));
mkdirSync(path.join(dist, 'assets'));
writeFileSync(path.join(dist, 'index.html'), '<!doctype html><html><body></body></html>');
afterAll(() => rmSync(dist, { recursive: true, force: true }));

const API_NOT_FOUND = problemBody('not_found', {
  detail: 'This server has no API route at that path.',
});

/** Every old path, as the app and the return page used to send it. */
const OLD_PATHS = [
  'POST /api/devices/sign-out-all',
  'POST /api/session-relay/passkeys/finish',
] as const;

/** Sent from the app's own origin, so the only thing that can refuse is the router. */
const FROM_THE_APP = { origin: SERVER_ORIGIN, 'content-type': 'application/json' };

const cases: ContractCase[] = OLD_PATHS.map((line): ContractCase => {
  const [method, at] = line.split(' ') as [string, string];
  return {
    name: `${line} is gone: the API 404`,
    method,
    path: at,
    headers: FROM_THE_APP,
    body: {},
    expect: { status: 404, body: API_NOT_FOUND },
  };
});

contractSuite('the old noun-path renames, with the app served', cases, {
  env: { NODE_ENV: 'production', CLIENT_DIST_PATH: dist },
});

/**
 * Contract (DOR-4982, A5, and DOR-4978): the old verb paths are gone. Each answers the API's
 * own 404 on the fully composed server with the app's pages served, so none
 * falls through to the page fallback, a catch-all or a proxy with weaker gates.
 * The relay message reads use one name for their id, `messageId`, and a request
 * with no id in that place matches no message.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';
import { problemBody } from '@dorkos/http-kit';

import { contractSuite, SERVER_ORIGIN, type ContractCase } from './harness.js';

const dist = mkdtempSync(path.join(tmpdir(), 'dorkos-contract-renamed-'));
mkdirSync(path.join(dist, 'assets'));
writeFileSync(path.join(dist, 'index.html'), '<!doctype html><html><body></body></html>');
afterAll(() => rmSync(dist, { recursive: true, force: true }));

const API_NOT_FOUND = problemBody('not_found', {
  detail: 'This server has no API route at that path.',
});

/** Every old path, as the app and the CLI used to send it. */
const OLD_PATHS = [
  'POST /api/agents/a1/mcp-servers/s1/enable',
  'POST /api/agents/a1/mcp-servers/s1/disable',
  'POST /api/agents/a1/mcp-servers/s1/test',
  'POST /api/computers/start',
  'POST /api/computers/stop',
  'POST /api/computers/sign-in',
  'POST /api/connectors/connections/c1/remove',
  'POST /api/marketplace/packages/p1/preview',
  'POST /api/sessions/11111111-1111-4111-8111-111111111111/tasks/t1/stop',
  // The hand routes renamed by DOR-4978.
  'POST /api/admin/reset/prepare',
  'POST /api/admin/reset',
  'POST /api/cloud/seats/s1/release',
  'POST /api/extensions/notes/forward/pending/p1/decline',
  'PUT /api/extensions/notes/rooms/r1/threads/e1/read',
  'POST /api/files/copy',
  'POST /api/relay/adapters/reload',
  'POST /api/relay/bindings/b1/test',
  'POST /api/remote-access/close',
  'POST /api/sign-in-landings/l1/retry',
] as const;

/**
 * Sent from the app's own origin with the app's client id, so the only thing
 * that can refuse is the router (the computers group refuses a request with no
 * client id before its routes are matched).
 */
const FROM_THE_APP = {
  origin: SERVER_ORIGIN,
  'content-type': 'application/json',
  'x-client-id': 'contract-test',
};

const cases: ContractCase[] = [
  ...OLD_PATHS.map((line): ContractCase => {
    const [method, at] = line.split(' ') as [string, string];
    return {
      name: `${line} is gone: the API 404`,
      method,
      path: at,
      headers: FROM_THE_APP,
      body: {},
      expect: { status: 404, body: API_NOT_FOUND },
    };
  }),
  {
    name: 'a relay message read with an empty id matches no message',
    path: '/api/relay/messages//trace',
    expect: { status: 404 },
  },
  {
    name: 'a relay message trace with an unknown id is no message',
    path: '/api/relay/messages/01ARZ3NDEKTSV4RRFFQ69G5FAV/trace',
    expect: { status: 404 },
  },
];

contractSuite('the old verb paths, with the app served', cases, {
  env: { NODE_ENV: 'production', CLIENT_DIST_PATH: dist, DORKOS_RELAY_ENABLED: 'true' },
});

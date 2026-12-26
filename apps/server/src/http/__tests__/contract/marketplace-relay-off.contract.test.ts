/**
 * Contract for `/api/marketplace` on a server with Relay off (DOR-4777). The
 * marketplace does not start without Relay, and its group used to be simply
 * missing, so every call got the API's bare 404 and `dorkos update` told the
 * person their DorkOS was older than the CLI. Now a stand-in answers every
 * path and method there with a 503 `marketplace_needs_relay` problem whose
 * detail is one sentence
 * saying what is off and how to turn it on, and the boot log says the same.
 *
 * With Relay on, the stand-in is never mounted: `marketplace-groups.contract.test.ts`
 * pins the real routes and the group's own 404s on that server.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { problemBody } from '@dorkos/http-kit';
import {
  BOOT_HOOK_TIMEOUT_MS,
  bootComposedServer,
  CASE_TIMEOUT_MS,
  checkContractCase,
  type ComposedServer,
} from './harness.js';

/** The sentence the server says while DORKOS_RELAY_ENABLED=false turns Relay off. */
const NEEDS_RELAY_SENTENCE =
  'The marketplace needs agent messaging (Relay), which DORKOS_RELAY_ENABLED=false ' +
  'turns off: set it to true, then restart DorkOS.';

/** What every call answers then: a problem document with that sentence as its detail. */
const NEEDS_RELAY = problemBody('marketplace_needs_relay', { detail: NEEDS_RELAY_SENTENCE });

describe('contract: the marketplace groups with Relay off', () => {
  let server: ComposedServer | undefined;
  beforeAll(async () => {
    server = await bootComposedServer({ DORKOS_RELAY_ENABLED: 'false' });
  }, BOOT_HOOK_TIMEOUT_MS);
  afterAll(async () => {
    await server?.close();
  }, 30_000);

  it.each([
    ['GET', '/api/marketplace/updates', undefined],
    ['GET', '/api/marketplace/sources', undefined],
    ['GET', '/api/marketplace/installed', undefined],
    ['GET', '/api/marketplace/packages/demo-pkg', undefined],
    ['POST', '/api/marketplace/packages/demo-pkg/preview', {}],
    ['POST', '/api/marketplace/packages/demo-pkg/install', { yes: true }],
    ['POST', '/api/marketplace/packages/demo-pkg/update', {}],
    ['POST', '/api/marketplace/updates', { apply: true }],
    ['GET', '/api/marketplace', undefined],
  ])(
    '%s %s answers 503 with the one sentence, not the bare 404',
    async (method, url, body) => {
      await checkContractCase(server!.baseUrl, {
        name: `${method} ${url}`,
        method,
        path: url,
        body,
        expect: {
          status: 503,
          headers: { 'content-type': 'application/problem+json' },
          body: NEEDS_RELAY,
        },
      });
    },
    CASE_TIMEOUT_MS
  );

  it(
    'still refuses a foreign Host before the stand-in answers',
    async () => {
      await checkContractCase(server!.baseUrl, {
        name: 'foreign host',
        path: '/api/marketplace/updates',
        headers: { host: 'evil.example.com' },
        expect: { status: 403 },
      });
    },
    CASE_TIMEOUT_MS
  );

  it(
    'says the same sentence in the boot log, with none of the old jargon',
    async () => {
      const logFile = path.join(server!.dorkHome, 'logs', 'dorkos.log');
      await vi.waitFor(
        () => expect(readFileSync(logFile, 'utf8')).toContain(NEEDS_RELAY_SENTENCE),
        {
          timeout: 10_000,
        }
      );
      expect(readFileSync(logFile, 'utf8')).not.toContain('requires extensionManager');
    },
    CASE_TIMEOUT_MS
  );
});

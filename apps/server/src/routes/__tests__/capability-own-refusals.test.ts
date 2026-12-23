/**
 * A capability's own refusals (`declarations/own-refusals.ts`, DOR-4978): a moved hand route's
 * refusal answers its exact status, code and sentence on the REST path and on `/invoke` alike,
 * and never the error's own words. The oracle is each hand route's answer as it wrote it
 * (`problem(c, code, { detail })`), built here with the same helper. The `/api` chain runs on
 * config and auth in a throwaway data folder; only the network and the tunnel stop are faked.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createDb, runMigrations } from '@dorkos/db';
import { problemBody } from '@dorkos/http-kit';
import { noopLogger } from '@dorkos/shared/logger';
import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';

import { initConfigManager } from '../../services/core/config-manager.js';
import { initAuth } from '../../services/core/auth/index.js';
import { composeRegistry, defineCapability } from '../../services/core/capabilities/index.js';
import { ownRefusals } from '../../services/core/capabilities/declarations/own-refusals.js';
import { tunnelManager } from '../../services/core/tunnel-manager.js';
import { tunnelCloseDomain } from '../../services/core/remote/tunnel-close-capability.js';
import { feedbackListDomain } from '../../services/telemetry/feedback-doors/feedback-list-capability.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';

const domains = [feedbackListDomain, tunnelCloseDomain];
const registry = composeRegistry(domains, { logger: noopLogger });
const server = listeningServer(
  honoGroupListener([
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: domains.flatMap((d) => d.capabilities),
      }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
  ])
);

let home: string;
beforeAll(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-own-refusals-'));
  vi.stubEnv('DORK_HOME', home);
  initConfigManager(home);
  const db = createDb(path.join(home, 'own-refusals-test.db'));
  runMigrations(db);
  initAuth(db, home);
});
afterAll(() => {
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** One route as its hand route was and as the mount serves it. */
interface Case {
  readonly name: string;
  readonly rest: { method: 'get' | 'delete'; path: string };
  readonly id: string;
  /** What the hand route answered, as it wrote it. */
  readonly hand: ReturnType<typeof problemBody>;
  /** The error the failing service throws; its words must never reach the answer. */
  readonly fail: () => void;
}

const SECRET_WORDS = 'internal words from the failing service';

const CASES: Case[] = [
  {
    name: 'GET /api/feedback/mine, the feedback site down',
    rest: { method: 'get', path: '/api/feedback/mine' },
    id: 'feedback.list_mine',
    // routes/feedback.ts, before the move.
    hand: problemBody('upstream_unavailable', { detail: 'Couldn’t reach the feedback service.' }),
    fail: () => vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error(SECRET_WORDS))),
  },
  {
    name: 'DELETE /api/tunnel, the stop failing',
    rest: { method: 'delete', path: '/api/tunnel' },
    id: 'tunnel.close_tunnel',
    // routes/tunnel.ts, before the move.
    hand: problemBody('internal_error', {
      detail: 'Couldn’t close your link. DorkOS can’t tell if it’s still on.',
    }),
    fail: () => {
      vi.spyOn(tunnelManager, 'stopOwnTunnel').mockRejectedValue(new Error(SECRET_WORDS));
    },
  },
];

describe('a capability answers its hand route’s own refusal', () => {
  describe.each(CASES)('$name', (c) => {
    it.each(['rest', 'invoke'] as const)('through %s', async (door) => {
      c.fail();
      const res =
        door === 'rest'
          ? await request(server)[c.rest.method](c.rest.path)
          : await request(server).post(`/api/capabilities/${c.id}/invoke`).send({});
      expect(res.status).toBe(c.hand.status);
      expect(res.headers['content-type']).toContain('application/problem+json');
      expect({ code: res.body.code, detail: res.body.detail }).toEqual({
        code: c.hand.code,
        detail: c.hand.detail,
      });
      expect(JSON.stringify(res.body)).not.toContain(SECRET_WORDS);
    });
  });
});

describe('ownRefusals', () => {
  it('documents each status once, with its sentences', () => {
    const { httpErrors } = ownRefusals({
      GONE: { status: 404, code: 'not_found', detail: 'Gone.', when: 'it is gone' },
      UNREACHABLE: {
        status: 502,
        code: 'upstream_unavailable',
        detail: 'Down.',
        when: 'the service is down',
      },
    });
    expect(httpErrors[404]).toEqual({
      description: '`not_found`: it is gone.',
      says: { GONE: { code: 'not_found', detail: 'Gone.' } },
    });
    expect(httpErrors[502]?.says).toEqual({
      UNREACHABLE: { code: 'upstream_unavailable', detail: 'Down.' },
    });
  });

  it('is refused at compose when a code’s status is not the declared one', () => {
    const wrong = ownRefusals({
      GONE: { status: 409, code: 'not_found', detail: 'Gone.', when: 'it is gone' },
    });
    const capability = defineCapability({
      id: 'probe.read',
      title: 'Read a probe',
      description: 'A probe for the compose check.',
      tier: 'observe',
      area: null,
      areaNote: 'a test probe',
      input: z.object({}),
      output: z.null(),
      surfaces: { http: { method: 'get', path: '/api/probe' } },
      httpErrors: wrong.httpErrors,
      invoke: async () => null,
    });
    expect(() =>
      composeRegistry([{ name: 'probe', capabilities: [capability] }], { logger: noopLogger })
    ).toThrow('`not_found` is not a 409 code.');
  });
});

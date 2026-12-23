/**
 * @vitest-environment node
 *
 * The marketplace precheck (`http.precheck: 'marketplace'`, DOR-4978): a
 * marketplace capability the mount serves answers exactly the marketplace-off
 * 503 that `/api/marketplace` answers by hand, on its REST path and on
 * `POST /api/capabilities/{id}/invoke`, before its input is read, and goes on
 * once the marketplace is on. Read on every request.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import { noopLogger } from '@dorkos/shared/logger';
import { problemBody } from '@dorkos/http-kit';

import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import type { MarketplaceMcpDeps } from '../../services/marketplace-mcp/marketplace-mcp-tools.js';
import { marketplaceDoorsDomain } from '../../services/marketplace/doors/marketplace-door-capabilities.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import {
  marketplaceOffReason,
  withMarketplacePrecheck,
  type MarketplaceMountFact,
  type MarketplaceOff,
} from '../marketplace-off.js';

/** What the app's deps say about the marketplace, steered per test. */
const fact: { -readonly [K in keyof MarketplaceMountFact]: MarketplaceMountFact[K] } = {};
let offNow: MarketplaceOff | undefined;

const registry = composeRegistry([marketplaceDoorsDomain], {
  logger: noopLogger,
  marketplaceDeps: {
    sourceManager: { get: async () => null },
    updateFlow: { clearMemos: () => {} },
  } as unknown as MarketplaceMcpDeps,
});
const ports = withMarketplacePrecheck(undefined, fact);
const server = listeningServer(
  honoGroupListener([
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: marketplaceDoorsDomain.capabilities,
        ports,
      }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry, ports) },
  ])
);

let home: string;
beforeAll(() => {
  home = mkdtempSync(path.join(tmpdir(), 'marketplace-precheck-'));
  initConfigManager(home);
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

/** Both doors onto the source refresh, with `body`. */
async function bothDoors(body: object) {
  return [
    await request(server).post('/api/marketplace/sources/refreshes').send(body),
    await request(server)
      .post('/api/capabilities/marketplace.create_source_refresh/invoke')
      .send(body),
  ];
}

describe('the marketplace precheck', () => {
  it.each([
    ['did not start (Relay off)', marketplaceOffReason(false, undefined), false],
    ['started, then its first scan failed', marketplaceOffReason(true, undefined), true],
  ])(
    'answers the off 503 on both doors when it %s, before the input is read',
    async (_l, off, started) => {
      fact.marketplace = started ? {} : undefined;
      fact.marketplaceOff = started ? undefined : off;
      offNow = started ? off : undefined;
      fact.marketplaceOffNow = () => offNow;
      for (const res of await bothDoors({ unexpected: true })) {
        expect(res.status).toBe(503);
        expect(res.headers['content-type']).toBe('application/problem+json');
        expect(res.body).toEqual(problemBody(off.code, { detail: off.message }));
      }
    }
  );

  it('answers the same 503 for a door that moved earlier (clearing the cache) on /invoke', async () => {
    const off = marketplaceOffReason(true, undefined);
    fact.marketplace = {};
    offNow = off;
    fact.marketplaceOffNow = () => offNow;
    const res = await request(server)
      .post('/api/capabilities/marketplace.clear_cache/invoke')
      .send({});
    expect(res.status).toBe(503);
    expect(res.body).toEqual(problemBody(off.code, { detail: off.message }));
  });

  it('goes on to the capability while the marketplace is on', async () => {
    fact.marketplace = {};
    fact.marketplaceOff = marketplaceOffReason(false, undefined); // ignored once it started
    offNow = undefined;
    fact.marketplaceOffNow = () => offNow;
    for (const res of await bothDoors({ name: 'no-such-source' })) {
      expect(res.status).toBe(404);
      expect(res.body).toEqual(
        problemBody('not_found', { detail: 'There is no package source by that name.' })
      );
    }
  });
});

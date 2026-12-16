/**
 * The page doors' HTTP rule the mount holds (spec `publish-and-share` §8.1,
 * PP45): a body `pageId` that differs from the path's is refused with `400
 * invalid_request` before the capability is reached, so nothing is written;
 * one that agrees reaches the capability, which saves the version. The
 * agreeing call runs behind the real `/api` chain, with sign-in off, so the
 * person at this computer is the caller.
 *
 * @vitest-environment node
 */
import { Hono } from 'hono';
import { beforeEach, describe, expect, it } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createTestDb } from '@dorkos/test-utils/db';

import type { ApiEnv } from '../../../http/api-chain.js';
import { honoGroupListener } from '../../../http/__tests__/hono-group-listener.js';
import { createCapabilityHttpRoutes } from '../../../routes/capability-http.js';
import { initAuth } from '../../core/auth/index.js';
import { initConfigManager } from '../../core/config-manager.js';
import { pageDomain } from '../index.js';
import { AS_MAYA, DECK, JUNIPER_ID, deckPort, ran, usePageHarness } from './page-fixtures.js';

/** The page doors with no registry behind them: any call that got past the mount says so. */
function doors() {
  const app = new Hono<ApiEnv>();
  app.use(async (c, next) => {
    c.set('body', await c.req.json().catch(() => undefined));
    await next();
  });
  app.route(
    '/',
    createCapabilityHttpRoutes({ registry: () => undefined, capabilities: pageDomain.capabilities })
  );
  return app;
}

const SEEN = {
  waysIn: { list: false, password: false, link: false },
  newestVersion: 1,
  pinnedVersion: null,
  shownDigest: 'a'.repeat(64),
  passwordGeneration: 0,
};

let deck: Record<string, string> = {};
const h = usePageHarness({ copy: deckPort(() => deck) });
const target = swappableServer();

beforeEach(() => {
  deck = { 'index.html': '<h1>Q3 deck</h1>' };
  initConfigManager(h.home);
  initAuth(createTestDb(), h.home);
});

/** The page doors behind the real chain, over the harness's registry. */
function served() {
  const routes = createCapabilityHttpRoutes({
    registry: () => h.registry,
    capabilities: pageDomain.capabilities,
  });
  return target.mount(honoGroupListener({ path: '/', routes }));
}

describe('a page id in the body and in the path (PP45)', () => {
  it('refuses one that differs, before the capability runs', async () => {
    const res = await doors().request('/api/pages/pg_maya_1/versions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pageId: 'pg_juniper_2', expectDigest: 'a'.repeat(64), expect: SEEN }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'invalid_request' });
  });

  it('lets one that agrees through to the capability, which saves the version', async () => {
    const published = await h.publish(AS_MAYA, { ...DECK, agentId: JUNIPER_ID });
    const pageId = String(published.pageId);
    deck = { 'index.html': '<h1>Q3 deck, edited</h1>' };
    const { digest } = ran(await h.call('page.preview', { pageId }, AS_MAYA));
    const { page } = ran(await h.call('page.get', { pageId }, AS_MAYA));
    const { waysIn, newestVersion, pinnedVersion, shownDigest, passwordGeneration } = page;
    const expect_ = { waysIn, newestVersion, pinnedVersion, shownDigest, passwordGeneration };
    const res = await request(served())
      .post(`/api/pages/${pageId}/versions`)
      .send({ pageId, expectDigest: digest, expect: expect_ });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ version: 2, shown: true, page: { pageId } });
  });
});

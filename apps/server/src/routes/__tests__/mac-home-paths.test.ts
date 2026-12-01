/**
 * A Mac home's two paths answer 404 on every listener but a pipe's own (spec
 * `space-computer-contract` §4.6, step W6; Security's M1): the app every
 * other listener reaches, and its one upgrade router.
 */
import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import type { ApiEnv } from '../../http/api-chain.js';
import {
  MAC_HOME_PATHS,
  createMacHomePathsRoutes,
  macHomePathsUpgradeRoute,
} from '../mac-home-paths.js';

describe('the Mac home’s paths off its pipes', () => {
  it('answer 404 for every method, never the app’s page', async () => {
    const app = new Hono<ApiEnv>();
    for (const path of MAC_HOME_PATHS) app.route(path, createMacHomePathsRoutes());
    for (const path of MAC_HOME_PATHS) {
      for (const method of ['GET', 'POST', 'PUT']) {
        const res = await app.request(path, { method });
        expect(res.status, `${method} ${path}`).toBe(404);
      }
    }
  });

  it('refuse an upgrade at either path, in any case, with 404', async () => {
    const route = macHomePathsUpgradeRoute();
    for (const path of ['/relay/computer', '/relay/link', '/RELAY/COMPUTER', '/relay/computer/']) {
      expect(route.pattern.test(path), path).toBe(true);
    }
    expect(route.pattern.test('/api/relay/computer')).toBe(false);
    expect(await route.authorize({} as never)).toEqual(
      expect.objectContaining({ ok: false, status: 404 })
    );
  });
});

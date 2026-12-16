/**
 * The marketplace's stand-in while it is not running on this computer
 * (DOR-4777): every path and method under `/api/marketplace` answers 503 with
 * one of the marketplace-off codes and one sentence a person can act on, never
 * the API's bare 404 (which the CLI reads as a DorkOS older than itself). It
 * only refuses: nothing it answers reads or writes anything.
 */
import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { problemBody } from '@dorkos/http-kit';
import { MARKETPLACE_OFF_CODES } from '@dorkos/shared/constants';
import type { ApiEnv } from '../../http/api-chain.js';
import {
  marketplaceOffReason,
  mountMarketplaceOff,
  type MarketplaceOff,
} from '../marketplace-off.js';

const SETTINGS_SENTENCE =
  'The marketplace needs agent messaging (Relay), which is off: turn it on in ' +
  'Settings › Advanced › Tools, then restart DorkOS.';
const ENV_SENTENCE =
  'The marketplace needs agent messaging (Relay), which DORKOS_RELAY_ENABLED=false ' +
  'turns off: set it to true, then restart DorkOS.';
const NOT_STARTED_SENTENCE =
  "The marketplace didn't start because extensions or agent messaging (Relay) " +
  'failed to start: the reason is in the DorkOS log.';

/** The stand-in mounted where `http/hono-api.ts` mounts it. */
function app(off: MarketplaceOff): Hono<ApiEnv> {
  const root = new Hono<ApiEnv>();
  mountMarketplaceOff(root, off);
  root.get('/api/health', (c) => c.json({ ok: true }));
  root.get('/api/marketplacex', (c) => c.notFound());
  return root;
}

describe('mountMarketplaceOff', () => {
  const reasons: Array<[string, MarketplaceOff]> = [
    ['Relay off', marketplaceOffReason(false, undefined)],
    ['failed to start', marketplaceOffReason(true, undefined)],
  ];

  describe.each(reasons)('(%s)', (_label, off) => {
    it.each([
      ['GET', '/api/marketplace/updates'],
      ['GET', '/api/marketplace/sources'],
      ['GET', '/api/marketplace/installed'],
      ['POST', '/api/marketplace/packages/demo/preview'],
      ['POST', '/api/marketplace/packages/demo/install'],
      ['POST', '/api/marketplace/updates'],
      ['DELETE', '/api/marketplace/sources/personal'],
      ['GET', '/api/marketplace'],
    ])('%s %s answers 503 with the reason', async (method, url) => {
      const res = await app(off).request(url, {
        method,
        ...(method === 'GET'
          ? {}
          : { body: '{}', headers: { 'content-type': 'application/json' } }),
      });

      expect(res.status).toBe(503);
      expect(res.headers.get('content-type')).toBe('application/problem+json');
      expect(await res.json()).toEqual(problemBody(off.code, { detail: off.message }));
    });
  });
  it('leaves every other path alone, a lookalike prefix included', async () => {
    const off = marketplaceOffReason(false, undefined);
    expect((await app(off).request('/api/health')).status).toBe(200);
    expect((await app(off).request('/api/marketplacex')).status).toBe(404);
  });
});

describe('marketplaceOffReason', () => {
  it('points at the Settings switch when the saved setting turned Relay off', () => {
    expect(marketplaceOffReason(false, undefined)).toEqual({
      code: 'marketplace_needs_relay',
      message: SETTINGS_SENTENCE,
    });
  });

  it('names the variable when DORKOS_RELAY_ENABLED=false turned it off, since it locks the switch', () => {
    expect(marketplaceOffReason(false, false)).toEqual({
      code: 'marketplace_needs_relay',
      message: ENV_SENTENCE,
    });
  });

  it('says it did not start, and where to look, when Relay was on but something failed', () => {
    for (const override of [undefined, true]) {
      expect(marketplaceOffReason(true, override)).toEqual({
        code: 'marketplace_not_started',
        message: NOT_STARTED_SENTENCE,
      });
    }
  });

  it('sends the codes the CLI reads from the shared constant', () => {
    expect(MARKETPLACE_OFF_CODES).toEqual({
      NEEDS_RELAY: 'marketplace_needs_relay',
      NOT_STARTED: 'marketplace_not_started',
    });
  });

  it.each([
    [false, undefined],
    [false, false],
    [true, undefined],
  ] as const)('is one plain sentence with no em dash (relay %s, env %s)', (on, override) => {
    const { message } = marketplaceOffReason(on, override);
    expect(message).not.toContain('—');
    expect(message).not.toContain('→');
    expect(message.match(/\.(\s|$)/g)).toHaveLength(1);
    expect(message).not.toMatch(/adapter|extensionManager|integration|connector|provider/i);
  });
});

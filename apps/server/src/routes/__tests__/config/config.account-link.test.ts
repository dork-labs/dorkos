/**
 * A stored "no" to linking usage data (`telemetry.linkAnalyticsToAccount:
 * false`) turns back on only at the owner's door, `PUT
 * /api/telemetry-account-link` (DOR-5723). No general config door writes any
 * other value: not `PATCH /api/config` from the person in the app, not `dorkos
 * config set`, not an agent's `config_patch`, nested or dotted. A "no" stays
 * open everywhere, because the first-run cards write it. And
 * `dorkos config reset telemetry` keeps a stored "no".
 */
import { describe, it, expect } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { asPerson, server, store, useFreshConfigApp } from './config.fixtures.js';
import {
  applyGuardedConfigWrite,
  LOCAL_OPERATOR_AUTHORITY,
  OPERATOR_TOOL_AUTHORITY,
} from '../../../services/core/operator/config-write.js';

const YES_PATCHES: Record<string, unknown>[] = [
  { telemetry: { linkAnalyticsToAccount: true } },
  { telemetry: { usage: true, userHasDecided: true, linkAnalyticsToAccount: true } },
  { 'telemetry.linkAnalyticsToAccount': true },
  { telemetry: { linkAnalyticsToAccount: 'true' } },
  { telemetry: { linkAnalyticsToAccount: null } },
];

/** Store the answer the first-run card's "Don't share" writes. */
async function storeNo() {
  const response = await asPerson(
    request(server)
      .patch('/api/config')
      .send({
        telemetry: {
          install: false,
          heartbeat: false,
          usage: false,
          linkAnalyticsToAccount: false,
          userHasDecided: true,
        },
      })
  );
  expect(response.status).toBe(200);
  expect((await store()).get('telemetry').linkAnalyticsToAccount).toBe(false);
}

describe('telemetry.linkAnalyticsToAccount at the general config doors', () => {
  useFreshConfigApp();

  it('takes a no from the person, as the first-run cards send it', async () => {
    await storeNo();
  });

  it('refuses anything but a no from PATCH /api/config, even for the signed-in person', async () => {
    await storeNo();
    for (const patch of YES_PATCHES) {
      const response = await asPerson(request(server).patch('/api/config').send(patch));
      expect(response.status, JSON.stringify(patch)).toBe(400);
      expect(JSON.stringify(response.body)).toContain('Turn on linking usage data');
    }
    expect((await store()).get('telemetry').linkAnalyticsToAccount).toBe(false);
  });

  it('refuses it from `dorkos config set` and an agent’s config_patch alike', async () => {
    await storeNo();
    for (const authority of [LOCAL_OPERATOR_AUTHORITY, OPERATOR_TOOL_AUTHORITY]) {
      for (const patch of YES_PATCHES) {
        const result = applyGuardedConfigWrite({
          patch,
          authority,
          source: 'dorkos config set',
          writer: { kind: 'unattributed' },
        });
        if (result.ok || result.kind !== 'refused') throw new Error('expected a refusal');
        expect(result.refusal).toMatchObject({
          status: 400,
          code: 'USE_ACCOUNT_LINK_SETTING',
          paths: ['telemetry.linkAnalyticsToAccount'],
        });
      }
    }
    expect((await store()).get('telemetry').linkAnalyticsToAccount).toBe(false);
  });

  it('keeps a stored no through `dorkos config reset telemetry`', async () => {
    await storeNo();
    (await store()).reset('telemetry');
    expect((await store()).get('telemetry').linkAnalyticsToAccount).toBe(false);
  });
});

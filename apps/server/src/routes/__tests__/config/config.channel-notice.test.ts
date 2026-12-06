/**
 * The per-build telemetry default's shown marker (`telemetry.channelNotice`,
 * ADR 261122-133041) is written by the server alone. No config door takes it:
 * not `PATCH /api/config` from the person in the app, not `dorkos config set`,
 * not an agent's `config_patch` — nested or dotted (DOR-4999).
 */
import { describe, it, expect } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { asPerson, server, store, useFreshConfigApp } from './config.fixtures.js';
import {
  applyGuardedConfigWrite,
  LOCAL_OPERATOR_AUTHORITY,
  OPERATOR_TOOL_AUTHORITY,
} from '../../../services/core/operator/config-write.js';

const SHOWN = { version: '0.146.0', informed: true, cardShown: true };
const PATCHES: Record<string, unknown>[] = [
  { telemetry: { channelNotice: SHOWN } },
  { telemetry: { userHasDecided: false, channelNotice: SHOWN } },
  { 'telemetry.channelNotice': SHOWN },
  { 'telemetry.channelNotice.informed': true },
];

describe('telemetry.channelNotice', () => {
  useFreshConfigApp();

  it('is refused from PATCH /api/config, even for the signed-in person, and nothing is written', async () => {
    for (const patch of PATCHES) {
      const response = await asPerson(request(server).patch('/api/config').send(patch));
      expect(response.status, JSON.stringify(patch)).toBe(400);
    }
    expect((await store()).get('telemetry').channelNotice).toBeNull();
  });

  it('is refused from `dorkos config set` and an agent’s config_patch alike', async () => {
    for (const authority of [LOCAL_OPERATOR_AUTHORITY, OPERATOR_TOOL_AUTHORITY]) {
      for (const patch of PATCHES) {
        const result = applyGuardedConfigWrite({
          patch,
          authority,
          source: 'dorkos config set',
          writer: { kind: 'unattributed' },
        });
        if (result.ok || result.kind !== 'refused') throw new Error('expected a refusal');
        expect(result.refusal).toMatchObject({
          status: 400,
          code: 'SERVER_RECORDED_SETTING',
          paths: ['telemetry.channelNotice'],
        });
      }
    }
    expect((await store()).get('telemetry').channelNotice).toBeNull();
  });

  it('still lets the person answer the consent question', async () => {
    const response = await asPerson(
      request(server)
        .patch('/api/config')
        .send({ telemetry: { userHasDecided: true, usage: true } })
    );
    expect(response.status).toBe(200);
    expect((await store()).get('telemetry')).toMatchObject({ userHasDecided: true, usage: true });
  });
});

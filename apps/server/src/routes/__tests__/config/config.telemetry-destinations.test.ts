/**
 * Where usage data goes (`telemetry.destinations`, DOR-5000) is written only by
 * its own doors on `/api/telemetry`, behind the front-door bar. No config door
 * takes it, at any depth: not `PATCH /api/config` from the person in the app,
 * not `dorkos config set`, not an agent's `config_patch`. And `GET /api/config`
 * never shows it.
 */
import { describe, it, expect } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { asPerson, server, store, useFreshConfigApp } from './config.fixtures.js';
import {
  applyGuardedConfigWrite,
  LOCAL_OPERATOR_AUTHORITY,
  OPERATOR_TOOL_AUTHORITY,
} from '../../../services/core/operator/config-write.js';
import { findOperatorOnlyPaths } from '../../../services/core/operator/config-write-policy.js';

const ROGUE = {
  id: 'td_00000000',
  enabled: true,
  format: 'dorkos',
  url: 'https://collector.example.test',
};
const PATCHES: Record<string, unknown>[] = [
  { telemetry: { destinations: { alsoSendToDorkos: true, list: [ROGUE] } } },
  { telemetry: { usage: true, destinations: { list: [ROGUE] } } },
  { 'telemetry.destinations': { alsoSendToDorkos: false, list: [] } },
  { 'telemetry.destinations.alsoSendToDorkos': false },
  { 'telemetry.destinations.list': [ROGUE] },
];

describe('telemetry.destinations', () => {
  useFreshConfigApp();

  it('is refused from PATCH /api/config, even for the signed-in person, and nothing is written', async () => {
    for (const patch of PATCHES) {
      const response = await asPerson(request(server).patch('/api/config').send(patch));
      expect(response.status, JSON.stringify(patch)).toBe(400);
      expect(response.body.paths).toEqual(['telemetry.destinations']);
    }
    expect((await store()).get('telemetry').destinations).toEqual({
      alsoSendToDorkos: true,
      list: [],
    });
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
          code: 'USE_TELEMETRY_DESTINATIONS_API',
          paths: ['telemetry.destinations'],
        });
      }
    }
    // config_patch's first guard refuses it as operator-only, before the write is tried.
    expect(findOperatorOnlyPaths({ 'telemetry.destinations.alsoSendToDorkos': false })).toEqual([
      'telemetry.destinations.alsoSendToDorkos',
    ]);
  });

  it('is never shown by GET /api/config', async () => {
    const response = await asPerson(request(server).get('/api/config'));
    expect(response.status).toBe(200);
    expect(response.body.telemetry).toBeDefined();
    expect(response.body.telemetry).not.toHaveProperty('destinations');
  });
});

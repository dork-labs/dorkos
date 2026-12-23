/**
 * The DorkOS account's reads on the capability mount (DOR-4978): the same
 * callers get the same answers the hand routes gave, refusals included, and an
 * install with no account asks the service nothing. The reads are handed fakes;
 * the `/api` chain runs on config and auth in a throwaway data folder.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, runMigrations } from '@dorkos/db';
import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import offersFixture from '@dork-labs/cloud-api/fixtures/v1/billing/offers.json' with { type: 'json' };
import nameFreeFixture from '@dork-labs/cloud-api/fixtures/v1/communities/name-check-free.json' with { type: 'json' };
import type { OffersResponse } from '@dork-labs/cloud-api';

import { logger } from '../../../../lib/logger.js';
import { initConfigManager } from '../../config-manager.js';
import { initAuth } from '../../auth/index.js';
import { capabilityGroup } from '../../../../http/__tests__/capability-group.js';
import { honoGroupListener } from '../../../../http/__tests__/hono-group-listener.js';
import { createCloudReadDomain, type CloudAccountReads } from '../cloud-read-capabilities.js';

/** What the fakes answer, as a test sets it. */
const world = { linked: true, spaces: true, offers: offersFixture as OffersResponse | Error };
/** Every read that reached the service. */
const asked: string[] = [];

const reads: CloudAccountReads = {
  linkSummary: () => ({ linked: world.linked, accountLabel: 'Pat', lastHeartbeatAt: null }),
  spacesEnabled: () => world.spaces,
  isLinked: () => world.linked,
  plan: async () => (asked.push('plan'), null),
  usage: async () => (asked.push('usage'), null),
  nudge: async () => (asked.push('nudge'), null),
  offers: async () => {
    asked.push('offers');
    if (world.offers instanceof Error) throw world.offers;
    return world.linked ? world.offers : null;
  },
  nameCheck: async (name) => (asked.push('name-check'), { ...nameFreeFixture, name }),
  orgs: async () => (asked.push('orgs'), null),
  seats: async () => (asked.push('seats'), null),
  members: async () => (asked.push('members'), null),
};

const server = listeningServer(honoGroupListener([capabilityGroup(createCloudReadDomain(reads))]));

let home: string;
beforeAll(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-cloud-reads-'));
  initConfigManager(home);
  const db = createDb(path.join(home, 'cloud-reads-test.db'));
  runMigrations(db);
  initAuth(db, home);
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));
beforeEach(() => {
  Object.assign(world, { linked: true, spaces: true, offers: offersFixture });
  asked.length = 0;
});
afterEach(() => vi.restoreAllMocks());

describe('the account reads', () => {
  it('answer an agent, as the hand routes did', async () => {
    for (const path of [
      '/status',
      '/plan',
      '/usage',
      '/nudge',
      '/offers',
      '/orgs',
      '/orgs/o1/seats',
    ]) {
      const res = await request(server)
        .get(`/api/cloud${path}`)
        .set('x-dorkos-agent', 'agent-token-abc');
      expect(res.status, path).toBe(200);
    }
  });

  it('pass the offers through as the service sent them', async () => {
    const res = await request(server).get('/api/cloud/offers').expect(200);
    expect(res.body).toEqual({ available: true, offers: offersFixture });
  });

  it('answer an unwell service with the fixed sentence and none of its words', async () => {
    world.offers = new Error('internal words');
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const res = await request(server).get('/api/cloud/offers').expect(502);
    expect(res.body).toMatchObject({
      code: 'upstream_unavailable',
      detail: 'Couldn’t reach your DorkOS account. Try again shortly.',
    });
    expect(JSON.stringify(res.body)).not.toContain('internal words');
    expect(warn).toHaveBeenCalledWith('[Cloud] Could not read offers', expect.anything());
  });

  it('refuse a repeated usage grouping with the hand route’s sentence, asking nothing', async () => {
    const res = await request(server).get('/api/cloud/usage?groupBy=seat&groupBy=day').expect(400);
    expect(res.body).toMatchObject({
      code: 'invalid_request',
      detail: 'Group usage by seat, model or day.',
    });
    expect(asked).toEqual([]);
  });
});

describe('GET /api/cloud/communities/name-check', () => {
  const NAME_CHECK = '/api/cloud/communities/name-check';

  it('is off while spaces are off, before the name is read, and never cached', async () => {
    world.spaces = false;
    const res = await request(server).get(`${NAME_CHECK}?name=Bad_Name`).expect(404);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({
      code: 'spaces_disabled',
      detail: 'Spaces are switched off. Turn them on in Settings → Advanced → Experiments.',
    });
  });

  it('refuses a name outside the grammar without asking the service', async () => {
    const res = await request(server).get(`${NAME_CHECK}?name=Bad_Name`).expect(400);
    expect(res.body).toMatchObject({
      code: 'invalid_request',
      detail: 'That isn’t a web address.',
    });
    expect(asked).toEqual([]);
  });

  it('passes the service’s answer on, never cached', async () => {
    const res = await request(server).get(`${NAME_CHECK}?name=night-shift`).expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      available: true,
      check: { ...nameFreeFixture, name: 'night-shift' },
    });
  });

  it('answers unavailable while unlinked, asking nothing', async () => {
    world.linked = false;
    const res = await request(server).get(`${NAME_CHECK}?name=acme`).expect(200);
    expect(res.body).toEqual({ available: false });
    expect(asked).toEqual([]);
  });
});

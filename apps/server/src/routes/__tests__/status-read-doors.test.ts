/**
 * Three plain reads on the capability mount (DOR-4978), each on its REST path and on
 * `POST /api/capabilities/{id}/invoke`: a waiting card's full list (`approvals.get_full_detail`),
 * where linking to a DorkOS account stands (`cloud.get_account_link`) and the person's own tunnel
 * (`tunnel.get_status`). Both doors answer the same callers in the same words, and a read that
 * fails puts nothing of the error in the answer or the log.
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudLinkStatus } from '@dorkos/shared/cloud-schemas';
import { noopLogger } from '@dorkos/shared/logger';
import type { TunnelStatus } from '@dorkos/shared/schemas';
import { createTestDb } from '@dorkos/test-utils/db';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import request from '@dorkos/test-utils/supertest';

import { useProgramKeys } from '../../http/__tests__/program-keys.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { logger } from '../../lib/logger.js';
import { ApprovalService } from '../../services/core/approvals/index.js';
import { approvalsDomain } from '../../services/core/approvals/approval-withdraw-capability.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { cloudLinkReadDomain } from '../../services/core/cloud/doors/cloud-link-read.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { createTunnelDomain } from '../../services/core/remote/doors/tunnel-close-capability.js';
import { setOwnTunnelStatusReader } from '../../services/core/remote/doors/tunnel-status-capability.js';
import { initCloudLinkManager } from '../../services/core/auth/cloud-link.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import '../cloud.js'; // Installs what `cloud.get_account_link` reads with.

const AGENT = { 'x-dorkos-agent': 'made-up-agent-token' };
const MARKER = 'made-up-secret-marker';

// A live key with its default reach, its own chats only: the gate verifies it (DOR-5313).
useProgramKeys([{ bearer: 'made-up-key', keyId: 'key-1', userId: 'user-program' }]);
const PROGRAM = { authorization: 'Bearer made-up-key' };

const TUNNEL: TunnelStatus = {
  enabled: true,
  connected: false,
  isRunning: true,
  url: 'https://made-up.ngrok.io',
  port: 4242,
  startedAt: null,
  authEnabled: false,
  tokenConfigured: true,
  domain: null,
};

const target = swappableServer();
let home: string;
let db: ReturnType<typeof createTestDb>;
let approvals: ApprovalService;
let link: () => CloudLinkStatus;
const suggestedDeviceName = vi.fn<() => string>();

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'status-read-doors-'));
  initConfigManager(home);
  db = createTestDb();
  approvals = new ApprovalService(db, { describeCapability: () => undefined });
  link = () => ({ state: 'idle' });
  suggestedDeviceName.mockReset().mockReturnValue('Made-up Mac');
  const manager = initCloudLinkManager();
  vi.spyOn(manager, 'getStatus').mockImplementation(() => link());
  vi.spyOn(manager, 'suggestedDeviceName').mockImplementation(suggestedDeviceName);
  setOwnTunnelStatusReader(() => TUNNEL);
  const domains = [approvalsDomain, cloudLinkReadDomain, createTunnelDomain()];
  const registry = composeRegistry(domains, { logger: noopLogger, approvalWithdrawDeps: { db } });
  const capabilities = registry.capabilities;
  target.mount(
    honoGroupListener([
      { path: '/', routes: createCapabilityHttpRoutes({ registry: () => registry, capabilities }) },
      { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
    ])
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  setOwnTunnelStatusReader(undefined);
  fs.rmSync(home, { recursive: true, force: true });
});

/** The REST path's answer and `/invoke`'s, which must be the same. */
async function bothDoors(
  url: string,
  id: string,
  input: Record<string, unknown> = {},
  headers: Record<string, string> = {}
) {
  const rest = await request(target.server).get(url).set(headers);
  const invoked = await request(target.server)
    .post(`/api/capabilities/${id}/invoke`)
    .set(headers)
    .send(input);
  expect([invoked.status, invoked.body]).toEqual([rest.status, rest.body]);
  return rest;
}

const fullDetail = (id: string, headers = {}) =>
  bothDoors(`/api/approvals/${id}/full-detail`, 'approvals.get_full_detail', { id }, headers);
const accountLink = (headers = {}) =>
  bothDoors('/api/cloud/account-link', 'cloud.get_account_link', {}, headers);
const tunnelStatus = (headers = {}) =>
  bothDoors('/api/tunnel/status', 'tunnel.get_status', {}, headers);

describe('the full list behind a waiting Marketplace card', () => {
  const summary = {
    operation: 'update' as const,
    packages: [
      {
        name: 'sample',
        where: 'plugin, for all agents',
        fromVersion: '1.0.0',
        toVersion: '1.1.0',
        power: 'none' as const,
        risks: [],
        unchangedCount: 3,
      },
    ],
    fullDetailLength: 12,
  };
  const ask = (marketplace?: { summary: typeof summary; fullDetail: string }) =>
    approvals.request({
      wholeRequest: { arguments: {} },
      capabilityId: 'marketplace.update',
      inputHash: 'made-up-hash',
      requestedBy: 'scout',
      summary: 'Update 1 installed package',
      ...(marketplace ? { marketplace } : {}),
    });

  it.each([
    ['the app', {}],
    ['an agent, as the card itself is readable', AGENT],
  ])('answers %s, without the token', async (_who, headers) => {
    const ticket = ask({ summary, fullDetail: 'all of it, whole' });
    const res = await fullDetail(ticket.approvalId, headers);
    expect([res.status, res.body]).toEqual([200, { kind: 'text', text: 'all of it, whole' }]);
    expect(res.text).not.toContain(ticket.token);
  });

  it('refuses a key that reaches only its own chats on both doors, as the card list does', async () => {
    const { approvalId } = ask({ summary, fullDetail: 'all of it, whole' });
    const rest = await request(target.server)
      .get(`/api/approvals/${approvalId}/full-detail`)
      .set(PROGRAM);
    const invoked = await request(target.server)
      .post('/api/capabilities/approvals.get_full_detail/invoke')
      .set(PROGRAM)
      .send({ id: approvalId });
    for (const res of [rest, invoked]) {
      expect([res.status, res.body.code]).toEqual([403, 'person_only']);
      expect(res.text).not.toContain('all of it');
    }
  });

  it('answers 404 for a card with no full list, one already decided, or no card', async () => {
    const decided = ask({ summary, fullDetail: 'all of it' });
    approvals.deny(decided.approvalId);
    for (const id of [ask().approvalId, decided.approvalId, 'made-up']) {
      const res = await fullDetail(id);
      expect([res.status, res.body.code, res.body.detail]).toEqual([
        404,
        'not_found',
        'No waiting card has a full list.',
      ]);
    }
  });
});

describe('where linking to a DorkOS account stands', () => {
  const pending = {
    userCode: 'WXYZ7890',
    verificationUri: 'https://example.com/activate',
    expiresAt: '2026-07-03T00:30:00Z',
  };

  it('shows the waiting code to the person, and only the state to an agent or a key', async () => {
    link = () => ({ state: 'pending', pending });
    expect((await accountLink()).body).toEqual({ state: 'pending', pending });
    for (const caller of [AGENT, PROGRAM]) {
      const res = await accountLink(caller);
      expect([res.status, res.body]).toEqual([200, { state: 'pending' }]);
    }
  });

  it('never works out the name a link would send for an agent', async () => {
    expect((await accountLink(AGENT)).body).toEqual({ state: 'idle' });
    expect(suggestedDeviceName).not.toHaveBeenCalled();
    expect((await accountLink()).body).toEqual({
      state: 'idle',
      suggestedDeviceName: 'Made-up Mac',
    });
  });
});

describe('the person’s own tunnel', () => {
  it('answers the status whole, so reconnecting reads apart from off (DOR-1738)', async () => {
    const res = await tunnelStatus();
    expect([res.status, res.body]).toEqual([200, TUNNEL]);
  });

  it('answers a program holding one of the person’s keys', async () => {
    const res = await tunnelStatus(PROGRAM);
    expect([res.status, res.body]).toEqual([200, TUNNEL]);
  });

  it.each([
    ['an agent', AGENT],
    ['an agent holding a key', { ...AGENT, ...PROGRAM }],
  ])('refuses %s, and never says the public address (DOR-3650)', async (_who, headers) => {
    const res = await tunnelStatus(headers);
    expect([res.status, res.body.code, res.body.detail]).toEqual([
      403,
      'person_only',
      'Agents can’t read remote access.',
    ]);
    expect(res.text).not.toContain('made-up.ngrok.io');
  });
});

describe('a read that fails', () => {
  const fail = () => {
    throw new TypeError(MARKER);
  };
  it.each([
    [
      'approvals.get_full_detail',
      () => void vi.spyOn(db, 'select').mockImplementation(fail),
      () => fullDetail('made-up'),
    ],
    ['cloud.get_account_link', () => void (link = fail), () => accountLink()],
    ['tunnel.get_status', () => setOwnTunnelStatusReader(fail), () => tunnelStatus()],
  ])('%s: the server’s own sentence, and no error text anywhere', async (id, breakIt, read) => {
    const levels = (['error', 'warn', 'info', 'debug'] as const).map((l) => vi.spyOn(logger, l));
    breakIt();
    const res = await read();
    expect([res.status, res.body.code, res.body.detail]).toEqual([
      500,
      'internal_error',
      'DorkOS hit an error. It’s in the server log.',
    ]);
    expect(levels[0]).toHaveBeenCalledWith(expect.any(String), {
      capabilityId: id,
      error: 'TypeError',
      code: 'UNEXPECTED_FAILURE',
    });
    const logged = levels.flatMap((spy) => spy.mock.calls).flat();
    const text = logged.map((v) => (v instanceof Error ? `${v.stack}` : JSON.stringify(v)));
    expect([...text, res.text].join()).not.toContain(MARKER);
  });
});

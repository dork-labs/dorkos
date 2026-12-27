/**
 * Who reaches the chat route doors after A1 ruling R6, beside what each got on
 * the hand routes:
 *
 * - a revoked agent token: its widening ask is refused with no card, as
 *   before; a plain change now meets the tool's gate and is refused (the
 *   tightening `relay.delete_binding` took in #4907);
 * - a program key: a plain change runs, as before; the widening door is a
 *   person's (`person_only`), where the hand route's hold refused it at the
 *   front door (`operator_only`);
 * - a device on your network: refused before the mount by the central list
 *   (`network-level.test.ts`), unchanged;
 * - an agent computer: the REST paths are the hub's, refused as every write
 *   `AGENT_COMPUTER_WRITES` does not list (`agent-writes-census.test.ts`), and
 *   `/invoke` refuses both new capabilities by id (`hub-owned.test.ts`).
 *
 * @vitest-environment node
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { initConfigManager } from '../../services/core/config-manager.js';
import { BindingStore } from '../../services/relay/binding-store.js';
import type { AdapterManager } from '../../services/relay/adapter-manager.js';
import type { RelayCore } from '@dorkos/relay';
import type { AgentIdentity } from '../../services/core/agent-identity/index.js';
import { relayRoutesListener } from './relay-routes-listener.js';
import { useProgramKeys } from '../../http/__tests__/program-keys.js';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';

// Spec right, setup changes (§8.7): this file tests each door's own answer to a key, so its key reaches all chats at Full.
beforeEach(() => everyKeyReachesAll(PROGRAM_LEVELS['Full autonomy']));
afterEach(() => installProgramReach(null));

const REVOKED: AgentIdentity = {
  agentPath: '/projects/revoked',
  displayName: 'Revoked',
  createdAt: '2026-11-01T00:00:00.000Z',
  inactive: 'revoked',
};

const target = swappableServer();
const KEY = 'live-key-for-chat-routes';

// A live program key, through the real `/api` chain's key check.
useProgramKeys([{ bearer: KEY, keyId: 'key-chat-routes', userId: 'user-program' }]);
let home: string;
let dir: string;
let store: BindingStore;
let id: string;

const manager = {
  getAdapter: vi.fn(() => ({ config: { id: 'tg', type: 'telegram' } })),
  getManifest: vi.fn(() => undefined),
  getBindingStore: vi.fn(() => store),
  getBindingRouter: vi.fn(() => undefined),
  getBridgeLifecycle: vi.fn(() => undefined),
  getMeshCore: vi.fn(() => undefined),
} as unknown as AdapterManager;

/** The Relay routes and the chat route doors, with the caller the test names. */
function app(revoked = false) {
  return target.mount(
    relayRoutesListener(
      { relayCore: {} as RelayCore, adapterManager: manager },
      {
        before: async (c, next) => {
          if (revoked) c.set('agentIdentity', REVOKED);
          await next();
        },
      }
    )
  );
}

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'dorkos-chat-route-callers-'));
  initConfigManager(home);
});
afterAll(() => rmSync(home, { recursive: true, force: true }));
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'dorkos-chat-route-store-'));
  store = new BindingStore(dir);
  await store.init();
  id = (await store.create({ adapterId: 'tg', agentId: 'agent-a', chatId: '1' })).id;
});
afterEach(async () => {
  await store.shutdown();
  rmSync(dir, { recursive: true, force: true });
});

describe('a revoked agent token', () => {
  it('is refused a plain change by the tool’s gate, and nothing changes (a tightening)', async () => {
    const res = await request(app(true))
      .patch(`/api/relay/bindings/${id}`)
      .set('X-DorkOS-Agent', 'revoked-token')
      .send({ label: 'Renamed' });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'forbidden', approvable: false });
    expect(store.getById(id)?.label).toBe('');
  });

  it('gets no card for a widening, as on the hand route', async () => {
    const res = await request(app(true))
      .post('/api/relay/bindings/widenings')
      .set('X-DorkOS-Agent', 'revoked-token')
      .send({ bindingId: id, canInitiate: true });
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('agent_identity_unverified');
    expect(res.body.detail).toBe('DorkOS couldn’t tell which agent asked, so nobody was asked.');
    expect(store.getById(id)?.canInitiate).toBe(false);
  });
});

describe('a program key', () => {
  it('makes a plain change, as on the hand route', async () => {
    const res = await request(app())
      .patch(`/api/relay/bindings/${id}`)
      .set('Authorization', `Bearer ${KEY}`)
      .send({ label: 'Renamed' });
    expect(res.status).toBe(200);
    expect(store.getById(id)?.label).toBe('Renamed');
  });

  it('is refused a widening whole on the plain door, and as not a person on the widening door', async () => {
    const plain = await request(app())
      .patch(`/api/relay/bindings/${id}`)
      .set('Authorization', `Bearer ${KEY}`)
      .send({ canInitiate: true });
    expect(plain.status).toBe(403);
    expect(plain.body.code).toBe('chat_route_widens');
    const widen = await request(app())
      .post('/api/relay/bindings/widenings')
      .set('Authorization', `Bearer ${KEY}`)
      .send({ bindingId: id, canInitiate: true });
    expect(widen.status).toBe(403);
    expect(widen.body.code).toBe('person_only');
    expect(store.getById(id)?.canInitiate).toBe(false);
  });
});

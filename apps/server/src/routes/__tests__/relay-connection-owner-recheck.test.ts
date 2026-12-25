/**
 * The owner recheck on a hold with no caller bar (`http.stepUp.recheck: 'account-owner'`,
 * DOR-4978), over real sign-ins: once the owner's connection save is held, nobody but the owner
 * gets it written. First through the real confirm route, then the held commit alone, so the
 * recheck is proven without the confirm route's own checks in front of it.
 */
import { inspect } from 'node:util';
import { Hono } from 'hono';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, session } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';

import type { ApiEnv } from '../../http/api-chain.js';
import { honoRequestFacts, type RequestFacts } from '../../http/request-facts.js';
import { peekHeldStepUp } from '../../services/core/auth/step-up/step-up-holds.js';
import {
  composeRegistry,
  personConfirmedHash,
  StepUpRequired,
  type CapabilityRequestFacts,
} from '../../services/core/capabilities/index.js';
import { RELAY_CONNECTION_WRITES } from '../../services/relay/bus-doors/relay-connection-writes.js';
import { routeDoorDeps } from '../../startup/steps/capability-wiring/route-door-deps.js';
import type { RelayRouteDeps } from '../relay.js';
import { connectionWritePort } from '../relay-adapter-setting-routes.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';
import { relayConnectionWritesGroup } from './relay-connection-writes-group.js';

const manager = {
  confirmReferences: vi.fn(async () => undefined),
  getCatalog: vi.fn(() => [
    {
      manifest: { displayName: 'Webhook' },
      instances: [{ id: 'wh', label: 'Deploy hooks', confirmation: { references: [] } }],
    },
  ]),
  testConnection: vi.fn(async () => ({ ok: true })),
  addAdapter: vi.fn(async () => undefined),
  updateConfig: vi.fn(async () => undefined),
  getAdapter: vi.fn(() => ({ config: { id: 'wh', type: 'webhook', enabled: true, config: {} } })),
  getManifest: vi.fn(() => undefined),
  resolveAdapterName: vi.fn(() => 'Deploy hooks'),
};

/** The facts of the last request to `/api/facts-probe`: a real signed-in owner's. */
let facts: RequestFacts;
const probe = new Hono<ApiEnv>();
probe.post('/', (c) => {
  facts = honoRequestFacts(c);
  return c.json({ ok: true });
});

const owner = frontDoorStepUpHarness(() => [
  relayConnectionWritesGroup(manager),
  { path: '/api/facts-probe', routes: probe },
]);

/** Every write the manager can make. */
const WRITES = [
  manager.testConnection,
  manager.addAdapter,
  manager.updateConfig,
  manager.confirmReferences,
];

// The `lan` sign-in is a device the owner let run agents; the other `lan` one is not.
beforeAll(() => {
  const pair = owner
    .currentCookie('lan')
    .split('; ')
    .find((c) => c.includes('session_token='))!;
  const token = decodeURIComponent(pair.split('=')[1]!).split('.')[0]!;
  owner
    .db()
    .update(session)
    .set({ networkAgentTurnsAt: new Date() })
    .where(eq(session.token, token))
    .run();
});

const SAVE = '/api/relay/adapters/wh/config';
const BODY = { config: { url: 'https://hooks.example.test', token: 'env:DEPLOY_TOKEN' } };

/** The owner's save, held for "Confirm it's you". */
async function heldSave(): Promise<string> {
  const held = await owner.call('patch', SAVE, 'own-tunnel').send(BODY);
  expect(held.status).toBe(428);
  return held.body.heldActionId as string;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('confirming the owner’s held connection save', () => {
  it('writes nothing for an agent, a key, the network or another sign-in, then writes for the owner', async () => {
    const id = await heldSave();
    const others = [
      owner.confirm(id, 'own-tunnel').set('X-DorkOS-Agent', 'made-up-token'),
      owner.confirm(id, 'own-tunnel').set('Authorization', 'Bearer made-up-key'),
      owner.confirm(id, 'own-tunnel').set('X-Api-Key', 'made-up-key'),
      owner.confirm(id, 'lan'),
      owner.confirm(id, 'own-tunnel', true),
    ];
    for (const other of others) {
      expect((await other).status).toBeGreaterThanOrEqual(400);
      expect(manager.updateConfig).not.toHaveBeenCalled();
    }
    const done = await owner.confirm(id, 'own-tunnel');
    expect(done.body).toMatchObject({ ok: true, status: 200 });
    expect(manager.updateConfig).toHaveBeenCalledExactlyOnceWith('wh', BODY.config, 'person');
  });

  it.each<[string, (real: RequestFacts) => RequestFacts, string]>([
    [
      'an agent',
      (real) => ({ ...real, headers: { ...real.headers, 'x-dorkos-agent': 'made-up-token' } }),
      'person_only',
    ],
    [
      'an API key',
      (real) => ({ ...real, user: { ...real.user!, credential: 'api-key' } }),
      'person_only',
    ],
    [
      'a signed-in person who isn’t the owner',
      (real) => ({ ...real, user: { ...real.user!, userId: 'made-up-teammate' } }),
      'owner_only',
    ],
  ])(
    'decides on the confirming request, not the held one: the commit refuses %s',
    async (_who, as, code) => {
      await owner.call('post', '/api/facts-probe', 'own-tunnel').send({}).expect(200);
      const entry = peekHeldStepUp(await heldSave())!;
      expect(await entry.commit(as(facts))).toMatchObject({ status: 403, body: { code } });
      expect(manager.updateConfig).not.toHaveBeenCalled();
      // The same commit as the owner writes, so the refusal was the recheck's.
      expect(await entry.commit(facts)).toMatchObject({ status: 200 });
      expect(manager.updateConfig).toHaveBeenCalledTimes(1);
    }
  );

  it.each([
    ['relay.test_connection', { type: 'webhook' }],
    ['relay.add_connection', { type: 'webhook', id: 'wh-new' }],
    ['relay.save_connection', { id: 'wh' }],
  ])('%s holds a typed key by its hash, and a changed key is not confirmed', async (id, rest) => {
    const { relayConnectionWrites } = routeDoorDeps({
      relay: { adapterManager: manager } as unknown as RelayRouteDeps,
    });
    const registry = composeRegistry(
      [{ name: 'relay', capabilities: [...RELAY_CONNECTION_WRITES] }],
      { logger: noopLogger, relayConnectionWrites }
    );
    const request = { accountOwner: true } as CapabilityRequestFacts;
    // Typed into a field, into JSON text and into an address, beside a setting that holds a test.
    const typed = (key: string) => ({
      ...rest,
      config: {
        token: key,
        headers: JSON.stringify({ Authorization: key }),
        url: `https://hooks.example.test/${key}`,
        other: 'env:DEPLOY_TOKEN',
      },
    });
    const holdOf = async (key: string) => {
      const held: unknown = await registry.invoke(id, typed(key), { request }).catch((e) => e);
      expect(held).toBeInstanceOf(StepUpRequired);
      return held as StepUpRequired;
    };
    const held = await holdOf('made-up-key-one');
    const shown = inspect(held, { depth: null, showHidden: true }) + JSON.stringify(held);
    expect(shown).not.toContain('made-up-key-one');
    expect((await holdOf('made-up-key-two')).statement.input).not.toEqual(held.statement.input);

    const confirmed = personConfirmedHash(id, held.inputHash);
    await expect(
      registry.invoke(id, typed('made-up-key-two'), { request, confirmed })
    ).rejects.toBeInstanceOf(StepUpRequired);
    for (const write of WRITES) expect(write).not.toHaveBeenCalled();
    // The key that was confirmed still goes through.
    await registry.invoke(id, typed('made-up-key-one'), { request, confirmed });
  });

  it.each([
    ['relay.test_connection', { type: 'webhook' }],
    ['relay.add_connection', { type: 'webhook', id: 'wh-new' }],
    ['relay.save_connection', { id: 'wh' }],
  ])('%s answers an in-process call with a refusal and writes nothing', async (id, rest) => {
    const { relayConnectionWrites } = routeDoorDeps({
      relay: { adapterManager: manager } as unknown as RelayRouteDeps,
    });
    const registry = composeRegistry(
      [{ name: 'relay', capabilities: [...RELAY_CONNECTION_WRITES] }],
      { logger: noopLogger, relayConnectionWrites }
    );
    const refusal: unknown = await registry.invoke(id, { ...rest, config: {} }).catch((e) => e);
    expect(refusal).toMatchObject({ payload: { code: 'RELAY_CONNECTION_PERSON_HERE' } });
    // Not a hold, so nothing asks the person to confirm it.
    expect(refusal).not.toBeInstanceOf(StepUpRequired);
    for (const write of WRITES) expect(write).not.toHaveBeenCalled();
  });

  it('a confirmed write that reaches the port from anyone but the owner writes nothing', async () => {
    const port = connectionWritePort({ adapterManager: manager as never });
    const call = { op: 'save', id: 'wh', config: BODY.config } as const;
    const caller = { owner: false, agentPresented: false, personHere: () => true };
    await expect(port.runSetting(call, caller, true)).rejects.toMatchObject({
      payload: { code: 'RELAY_CONNECTION_PERSON_HERE' },
    });
    expect(manager.updateConfig).not.toHaveBeenCalled();
    await port.runSetting(call, { ...caller, owner: true }, true);
    expect(manager.updateConfig).toHaveBeenCalledOnce();
  });

  it.each<[string, object]>([
    ['relay.test_connection', { type: 'webhook', ...BODY }],
    ['relay.add_connection', { type: 'webhook', id: 'wh-new', ...BODY }],
    ['relay.save_connection', { id: 'wh', ...BODY }],
    ['relay.confirm_connection_settings', { id: 'wh', fingerprint: 'fp' }],
    ['relay.unconfirm_connection_settings', { id: 'wh' }],
  ])('%s refuses the network by id, on a device let run agents or not', async (id, input) => {
    for (const notAllowed of [true, false]) {
      const res = await owner
        .call('post', `/api/capabilities/${id}/invoke`, 'lan', notAllowed)
        .send(input);
      expect(res.body).toMatchObject({ status: 403, code: 'not_from_network' });
    }
    for (const write of WRITES) expect(write).not.toHaveBeenCalled();
  });

  it('a save held by id is not confirmed from the network, then writes once for the owner', async () => {
    const held = await owner
      .call('post', '/api/capabilities/relay.save_connection/invoke', 'own-tunnel')
      .send({ id: 'wh', ...BODY });
    expect(held.status).toBe(428);
    const id = held.body.heldActionId as string;
    expect((await owner.confirm(id, 'lan')).status).toBe(403);
    for (const write of WRITES) expect(write).not.toHaveBeenCalled();
    expect((await owner.confirm(id, 'own-tunnel')).body).toMatchObject({ ok: true, status: 200 });
    expect(manager.updateConfig).toHaveBeenCalledExactlyOnceWith('wh', BODY.config, 'person');
  });

  it('never starts from the network', async () => {
    expect((await owner.call('patch', SAVE, 'lan').send(BODY)).status).toBe(403);
    expect(manager.updateConfig).not.toHaveBeenCalled();
  });
});

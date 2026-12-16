/**
 * Where usage data goes, on `/api/telemetry-destinations` (DOR-5000), behind the real
 * chain: a real owner with a real sign-in, the real step-up routes and the
 * real capability mount. What waits for "Confirm it's you" is decided from
 * what is stored; agents, keys and the network are refused; no answer carries
 * a secret. The credential store is a map and the test send a fake.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { logger } from '../../../../lib/logger.js';
import { composeRegistry } from '../../../core/capabilities/index.js';
import { personBarPassed } from '../../../core/capabilities/context/owner-authority.js';
import { sealHeldState } from '../../../core/capabilities/capability-definition.js';
import { personConfirmed } from '../../../core/capabilities/declarations/confirm-first.js';
import { configManager } from '../../../core/config-manager.js';
import type { CredentialStore } from '../../../core/credential-provider.js';
import { resetHeldStepUpsForTests } from '../../../core/auth/step-up/step-up-holds.js';
import { createCapabilityHttpRoutes } from '../../../../routes/capability-http.js';
import { frontDoorStepUpHarness } from '../../../../routes/__tests__/front-door-step-up-harness.js';
import { telemetryDestinationDomain } from '../destination-capabilities.js';
import { TelemetryDestinationStore } from '../destination-store.js';
import { DestinationTestLimiter } from '../destination-test.js';

const held = new Map<string, string>();
const secrets: CredentialStore = {
  put: async (name, secret) => (held.set(name, secret), `file:${name}`),
  get: async (name) => held.get(name) ?? null,
  delete: async (name) => void held.delete(name),
};
let environment: Record<string, string> = {};
const sendTest = vi.fn(async () => ({ ok: true, status: 200, latencyMs: 12 }));
const audit = vi.fn();
let registry: ReturnType<typeof composeRegistry>;

const owner = frontDoorStepUpHarness(() => {
  const store = new TelemetryDestinationStore({
    read: () => configManager.get('telemetry').destinations,
    write: (destinations) =>
      configManager.set('telemetry', { ...configManager.get('telemetry'), destinations }),
    secrets,
    hub: () => false,
  });
  registry = composeRegistry([telemetryDestinationDomain], {
    logger: logger as never,
    telemetryDestinationDeps: {
      store,
      readEnv: () => environment,
      defaultOverride: () => false,
      audit,
      sendTest,
      limiter: new DestinationTestLimiter(),
    },
  });
  return [
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: telemetryDestinationDomain.capabilities,
      }),
    },
  ];
});

const KEY = 'phc_made_up_project_key';
const POSTHOG = { format: 'posthog', host: 'https://eu.i.posthog.com', projectKey: KEY };

beforeEach(() => {
  resetHeldStepUpsForTests();
  environment = {};
  held.clear();
  sendTest.mockClear();
  audit.mockClear();
  configManager.set('telemetry', {
    ...configManager.get('telemetry'),
    destinations: { alsoSendToDorkos: true, list: [] },
  });
});

/** Add a destination through the door: held, then confirmed. Its view. */
async function add(body: Record<string, unknown> = POSTHOG) {
  const asked = await owner.call('post', '/api/telemetry-destinations').send(body);
  expect(asked.status).toBe(428);
  const done = await owner.confirm(asked.body.heldActionId as string);
  expect(done.body).toMatchObject({ ok: true, status: 201 });
  return done.body.result as { id: string };
}

describe('adding a destination', () => {
  it('waits for the owner, and never answers or stores its key in config', async () => {
    const { id } = await add();
    const list = await owner.call('get', '/api/telemetry-destinations');
    expect(list.status).toBe(200);
    expect(list.body.destinations).toEqual([
      expect.objectContaining({ id, format: 'posthog', keySet: true }),
    ]);
    const everything = JSON.stringify([list.body, configManager.get('telemetry')]);
    expect(everything).not.toContain(KEY);
    expect(held.get(`telemetry-destination:${id}:key`)).toBe(KEY);
    expect(JSON.stringify(audit.mock.calls)).not.toContain(KEY);
  });

  it('refuses an address the rules refuse before anything is held', async () => {
    const res = await owner
      .call('post', '/api/telemetry-destinations')
      .send({ format: 'otlp', endpoint: 'http://169.254.169.254/latest' });
    expect(res.status).toBe(422);
    expect(res.body.heldActionId).toBeUndefined();
  });
});

describe('changing a destination', () => {
  it('renames and turns off at once, and holds a new address or turning it back on', async () => {
    const { id } = await add();
    const path = `/api/telemetry-destinations/${id}`;
    expect((await owner.call('patch', path).send({ name: 'Ours' })).status).toBe(200);
    expect((await owner.call('patch', path).send({ enabled: false })).status).toBe(200);
    for (const change of [
      { enabled: true },
      { host: 'https://us.i.posthog.com' },
      { projectKey: 'phc_x' },
    ]) {
      const asked = await owner.call('patch', path).send(change);
      expect(asked.status, JSON.stringify(change)).toBe(428);
    }
  });

  it('removes a destination and its key at once', async () => {
    const { id } = await add();
    expect((await owner.call('delete', `/api/telemetry-destinations/${id}`)).status).toBe(204);
    expect(held.size).toBe(0);
  });

  it('keeps every audit row it records to the owner alone', async () => {
    const { id } = await add();
    const path = `/api/telemetry-destinations/${id}`;
    await owner.call('patch', path).send({ name: 'Ours' });
    await owner.call('delete', path);
    await owner
      .call('put', '/api/telemetry-destinations/built-in')
      .send({ alsoSendToDorkos: false });
    expect(audit.mock.calls.map(([row]) => row.action)).toEqual([
      'telemetry-destination.added',
      'telemetry-destination.changed',
      'telemetry-destination.removed',
      'telemetry-destination.built-in',
    ]);
    for (const [row] of audit.mock.calls) expect(row).toMatchObject({ visibility: 'admins' });
    // No address or name reaches the audit at all.
    const recorded = JSON.stringify(audit.mock.calls);
    expect(recorded).not.toContain('posthog.com');
    expect(recorded).not.toContain('Ours');
  });
});

describe('who may', () => {
  it('refuses an agent before anything is read or held', async () => {
    for (const [method, path] of [
      ['get', '/api/telemetry-destinations'],
      ['post', '/api/telemetry-destinations'],
    ] as const) {
      const res = await owner
        .call(method, path)
        .set('X-DorkOS-Agent', 'made-up-token')
        .send(POSTHOG);
      expect(res.status, path).toBe(403);
      expect(res.body.heldActionId).toBeUndefined();
    }
  });

  it('refuses a person the front-door bar does not admit, and a program holding a key', async () => {
    const { id } = await add();
    const elsewhere = {
      personBar: personBarPassed('person'),
      request: { frontDoorOwner: false, frontDoorElsewhere: true },
    } as never;
    await expect(
      registry.invoke('telemetry.remove_destination', { id }, elsewhere)
    ).rejects.toMatchObject({ payload: { code: 'TELEMETRY_DESTINATION_FRONT_DOOR' } });
    await expect(
      registry.invoke('telemetry.list_destinations', {}, { personBar: personBarPassed('program') })
    ).rejects.toMatchObject({ payload: { code: 'TELEMETRY_DESTINATION_PERSON_ONLY' } });
    // Listing needs the owner too: a listed address can carry a path only the owner should see.
    const notTheOwner = {
      personBar: personBarPassed('person'),
      request: { frontDoorOwner: false, frontDoorElsewhere: false },
    } as never;
    await expect(
      registry.invoke('telemetry.list_destinations', {}, notTheOwner)
    ).rejects.toMatchObject({ payload: { code: 'TELEMETRY_DESTINATION_FRONT_DOOR' } });
    expect(configManager.get('telemetry').destinations.list).toHaveLength(1);
  });

  it('refuses a change from the network, even one that would run at once', async () => {
    const { id } = await add();
    const res = await owner.call('delete', `/api/telemetry-destinations/${id}`, 'lan');
    expect(res.status).toBe(403);
    expect(configManager.get('telemetry').destinations.list).toHaveLength(1);
  });
});

describe('testing a destination', () => {
  it('tests a saved destination only, refused under the kill switch and past the rate', async () => {
    const { id } = await add();
    const path = `/api/telemetry-destinations/${id}/test-events`;
    expect(
      (await owner.call('post', '/api/telemetry-destinations/td_00000000/test-events')).status
    ).toBe(404);
    environment = { DO_NOT_TRACK: '1' };
    expect((await owner.call('post', path)).status).toBe(409);
    environment = {};
    const first = await owner.call('post', path);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ ok: true, status: 200, latencyMs: 12 });
    expect((await owner.call('post', path)).status).toBe(429);
    expect(sendTest).toHaveBeenCalledTimes(1);
  });
});

describe('dorkos.ai as the built-in destination', () => {
  it('stops at once, waits for the owner to start again, and follows the env sink when set', async () => {
    const off = await owner
      .call('put', '/api/telemetry-destinations/built-in')
      .send({ alsoSendToDorkos: false });
    expect(off.status).toBe(200);
    expect(off.body.builtIn).toEqual({ value: 'none', source: 'config' });
    const on = await owner
      .call('put', '/api/telemetry-destinations/built-in')
      .send({ alsoSendToDorkos: true });
    expect(on.status).toBe(428);
    // Turning it back on runs only as a hold confirmed against the state it is in now.
    const input = { alsoSendToDorkos: true };
    for (const heldState of [undefined, sealHeldState(JSON.stringify(input))]) {
      const confirmedElsewhere = {
        personBar: personBarPassed('person'),
        request: { frontDoorOwner: true, frontDoorElsewhere: false },
        confirmed: personConfirmed('telemetry.set_built_in_destination', input, heldState),
      } as never;
      await expect(
        registry.invoke('telemetry.set_built_in_destination', input, confirmedElsewhere)
      ).rejects.toMatchObject({ payload: { code: 'TELEMETRY_DESTINATION_CHANGED' } });
    }
    expect(configManager.get('telemetry').destinations.alsoSendToDorkos).toBe(false);
    const confirmed = await owner.confirm(on.body.heldActionId as string);
    expect(confirmed.body).toMatchObject({ ok: true, status: 200 });
    expect(configManager.get('telemetry').destinations.alsoSendToDorkos).toBe(true);

    environment = { DORKOS_TELEMETRY_SINK: 'posthog', DORKOS_POSTHOG_HOST: 'https://x.test' };
    const view = await owner.call('get', '/api/telemetry-destinations');
    expect(view.body.builtIn).toEqual({
      value: 'posthog',
      source: 'env',
      envVar: 'DORKOS_TELEMETRY_SINK',
    });
    expect(view.body.envPosthog).toEqual({ host: 'https://x.test', keySet: false });
    const locked = await owner
      .call('put', '/api/telemetry-destinations/built-in')
      .send({ alsoSendToDorkos: false });
    expect(locked.status).toBe(409);
  });
});

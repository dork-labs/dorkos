/**
 * A message's delivery status read by its capability's id (`relay.get_delivery_status`,
 * DOR-4978) asks the same sign-in and reads the same receipts as its own path. The path's
 * own answers are in `relay-delivery-receipts.test.ts`, over a real store.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { noopLogger } from '@dorkos/shared/logger';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { useProgramKeys } from '../../http/__tests__/program-keys.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { RELAY_BUS_DOMAINS } from '../../services/relay/bus-doors/relay-bus-capabilities.js';
import { relayBusDepsFrom } from '../../services/relay/bus-doors/relay-bus-deps.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';

const MESSAGE = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const PATH = `/api/relay/messages/${MESSAGE}/status`;
const BY_ID = '/api/capabilities/relay.get_delivery_status/invoke';
const target = swappableServer();
useProgramKeys([{ bearer: 'made-up-key', keyId: 'key-made-up', userId: 'made-up-account' }]);

const getDeliveryReceipt = vi.fn();
let home: string;

beforeEach(() => {
  everyKeyReachesAll();
  home = mkdtempSync(join(tmpdir(), 'delivery-status-'));
  initConfigManager(home);
  getDeliveryReceipt.mockReset();
  const domain = RELAY_BUS_DOMAINS.find(({ capabilities }) =>
    capabilities.some(({ id }) => id === 'relay.get_delivery_status')
  )!;
  const deps = relayBusDepsFrom({ relayCore: { getDeliveryReceipt } as never });
  target.mount(
    honoGroupListener([
      capabilityGroup(domain, deps),
      {
        path: '/api/capabilities',
        routes: createCapabilitiesInvokeRoutes(
          composeRegistry([domain], { logger: noopLogger, ...deps })
        ),
      },
    ])
  );
});
afterEach(() => {
  installProgramReach(null);
  rmSync(home, { recursive: true, force: true });
});

/** The same read on its own path and by id. */
async function onBoth(headers: Record<string, string> = {}) {
  return [
    await request(target.server).get(PATH).set(headers),
    await request(target.server).post(BY_ID).set(headers).send({ messageId: MESSAGE }),
  ];
}

describe('a delivery status, on its path and by id', () => {
  it('asks for a sign-in where login is on, before any receipt is read', async () => {
    configManager.set('auth', { enabled: true });
    for (const res of await onBoth()) {
      expect([res.status, res.body.code]).toEqual([401, 'AUTH_REQUIRED']);
    }
    expect(getDeliveryReceipt).not.toHaveBeenCalled();
  });

  it('reads one account’s receipts where login is on, and every one where it is off', async () => {
    for (const enabled of [true, false]) {
      configManager.set('auth', { enabled });
      getDeliveryReceipt.mockClear();
      const answers = await onBoth({ Authorization: 'Bearer made-up-key' });
      expect(answers.map(({ status }) => status)).toEqual([404, 404]);
      const [[, onPath], [, byId]] = getDeliveryReceipt.mock.calls as [unknown[], unknown[]];
      expect(byId).toEqual(onPath);
      expect(onPath).toMatchObject(
        enabled ? { loginEnabled: true, userId: 'made-up-account' } : { loginEnabled: false }
      );
    }
  });

  it('keeps an unexpected error’s own words out of the answer', async () => {
    configManager.set('auth', { enabled: false });
    getDeliveryReceipt.mockImplementation(() => {
      throw new Error('made-up-private-marker');
    });
    for (const res of await onBoth()) {
      expect([res.status, res.body.code]).toEqual([503, 'temporarily_unavailable']);
      expect(res.text).not.toContain('made-up-private-marker');
    }
  });

  it('reads no receipt for a door that can’t say whether a sign-in was asked for', async () => {
    const deps = relayBusDepsFrom({ relayCore: { getDeliveryReceipt } as never });
    const registry = composeRegistry(RELAY_BUS_DOMAINS, { logger: noopLogger, ...deps });
    await expect(
      registry.invoke('relay.get_delivery_status', { messageId: MESSAGE })
    ).rejects.toMatchObject({ payload: { code: 'NOT_ON_THIS_SURFACE' } });
    expect(getDeliveryReceipt).not.toHaveBeenCalled();
  });
});

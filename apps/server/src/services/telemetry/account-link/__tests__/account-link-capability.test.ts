/**
 * The account link's owner door, `PUT /api/telemetry-account-link` (DOR-5723),
 * behind the real chain: a real owner with a real sign-in, the real step-up
 * routes and the real capability mount. A stored "no" turns back on only for
 * the owner at this computer, after "Confirm it's you"; turning it off runs at
 * once; nothing is sent; each change leaves one audit row.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  accountLinkHeldUntilNextLink,
  holdAccountLinkUntilNextLink,
} from '../../../../lib/identity/telemetry-id.js';
import { logger } from '../../../../lib/logger.js';
import { composeRegistry } from '../../../core/capabilities/index.js';
import { personBarPassed } from '../../../core/capabilities/context/owner-authority.js';
import { personConfirmed } from '../../../core/capabilities/declarations/confirm-first.js';
import { configManager } from '../../../core/config-manager.js';
import { resetHeldStepUpsForTests } from '../../../core/auth/step-up/step-up-holds.js';
import { createCapabilityHttpRoutes } from '../../../../routes/capability-http.js';
import { frontDoorStepUpHarness } from '../../../../routes/__tests__/front-door-step-up-harness.js';
import { telemetryDestinationDomain } from '../../sink/destination-capabilities.js';
import { TelemetryDestinationStore } from '../../sink/destination-store.js';
import { DestinationTestLimiter } from '../../sink/destination-test.js';
import { accountLinkCapabilities } from '../account-link-capability.js';

const PATH = '/api/telemetry-account-link';
const audit = vi.fn();
/** A throwaway folder the real hold marker is written to. */
const holdHome = fs.mkdtempSync(path.join(os.tmpdir(), 'account-link-hold-'));
const holdUntilNextLink = vi.fn(() => holdAccountLinkUntilNextLink(holdHome));
const held = () => accountLinkHeldUntilNextLink(holdHome);
let registry: ReturnType<typeof composeRegistry>;

const owner = frontDoorStepUpHarness(() => {
  const store = new TelemetryDestinationStore({
    read: () => configManager.get('telemetry').destinations,
    write: () => undefined,
    secrets: { put: async () => '', get: async () => null, delete: async () => undefined },
    hub: () => false,
  });
  registry = composeRegistry([telemetryDestinationDomain], {
    logger: logger as never,
    telemetryDestinationDeps: {
      store,
      readEnv: () => ({}),
      defaultOverride: () => false,
      audit: vi.fn(),
      sendTest: vi.fn(),
      limiter: new DestinationTestLimiter(),
    },
    telemetryAccountLinkDeps: {
      read: () => configManager.get('telemetry').linkAnalyticsToAccount,
      write: (on) =>
        configManager.set('telemetry', {
          ...configManager.get('telemetry'),
          linkAnalyticsToAccount: on,
        }),
      holdUntilNextLink,
      // Linked now: a held yes waits for the next link.
      waitingForLink: held,
      audit,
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

/** Store an answer as the first-run card's "Don't share" would. */
function storeNo() {
  configManager.set('telemetry', {
    ...configManager.get('telemetry'),
    usage: true,
    userHasDecided: true,
    linkAnalyticsToAccount: false,
  });
}

const stored = () => configManager.get('telemetry').linkAnalyticsToAccount;

beforeEach(() => {
  resetHeldStepUpsForTests();
  audit.mockClear();
  holdUntilNextLink.mockClear();
  fs.rmSync(path.join(holdHome, 'telemetry-id.link-held'), { force: true });
  storeNo();
});

afterAll(() => {
  fs.rmSync(holdHome, { recursive: true, force: true });
});

describe('turning a stored no back on', () => {
  it('waits for "Confirm it\'s you", then only records the choice and holds the tie', async () => {
    const asked = await owner.call('put', PATH).send({ on: true });
    expect(asked.status).toBe(428);
    expect(stored()).toBe(false);
    expect(await held()).toBe(false);

    const done = await owner.confirm(asked.body.heldActionId as string);
    expect(done.body).toMatchObject({ ok: true, status: 200 });
    expect(done.body.result).toEqual({ linkAnalyticsToAccount: true, waitingForLink: true });
    expect(stored()).toBe(true);
    // The tie happens at the next account link, never at the write: a computer linked now is
    // held back, on disk, until a link completes again.
    expect(await held()).toBe(true);
    expect(holdUntilNextLink).toHaveBeenCalledTimes(1);
  });

  it('refuses a confirmation made against another state', async () => {
    const input = { on: true };
    for (const heldState of [undefined, 'not-the-sealed-state']) {
      const confirmedElsewhere = {
        personBar: personBarPassed('person'),
        request: { frontDoorOwner: true, frontDoorElsewhere: false },
        confirmed: personConfirmed('telemetry.set_account_link', input, heldState),
      } as never;
      await expect(
        registry.invoke('telemetry.set_account_link', input, confirmedElsewhere)
      ).rejects.toMatchObject({ payload: { code: 'TELEMETRY_DESTINATION_CHANGED' } });
    }
    expect(stored()).toBe(false);
  });
});

describe('reading it', () => {
  it('says an unset choice waits too, as after a forget on a linked computer', async () => {
    configManager.set('telemetry', {
      ...configManager.get('telemetry'),
      linkAnalyticsToAccount: undefined,
    });
    await holdAccountLinkUntilNextLink(holdHome);
    expect((await owner.call('get', PATH)).body).toEqual({
      linkAnalyticsToAccount: null,
      waitingForLink: true,
    });
  });

  it('answers the stored choice and whether a yes waits for the next link', async () => {
    expect((await owner.call('get', PATH)).body).toEqual({
      linkAnalyticsToAccount: false,
      waitingForLink: false,
    });
    const on = await owner.call('put', PATH).send({ on: true });
    await owner.confirm(on.body.heldActionId as string);
    expect((await owner.call('get', PATH)).body).toEqual({
      linkAnalyticsToAccount: true,
      waitingForLink: true,
    });
  });

  it('refuses an agent', async () => {
    const res = await owner.call('get', PATH).set('X-DorkOS-Agent', 'made-up-token');
    expect(res.status).toBe(403);
  });
});

describe('turning it off', () => {
  it('runs at once, and on → off → on works both ways', async () => {
    const on = await owner.call('put', PATH).send({ on: true });
    await owner.confirm(on.body.heldActionId as string);
    expect(stored()).toBe(true);

    const off = await owner.call('put', PATH).send({ on: false });
    expect(off.status).toBe(200);
    expect(stored()).toBe(false);

    const again = await owner.call('put', PATH).send({ on: true });
    expect(again.status).toBe(428);
    await owner.confirm(again.body.heldActionId as string);
    expect(stored()).toBe(true);
  });
});

describe('the audit row', () => {
  it('records each change with the old and new value, for the owner alone', async () => {
    const on = await owner.call('put', PATH).send({ on: true });
    await owner.confirm(on.body.heldActionId as string);
    await owner.call('put', PATH).send({ on: false });
    // Writing what is already stored changes nothing, so it records nothing.
    await owner.call('put', PATH).send({ on: false });

    expect(audit.mock.calls.map(([row]) => [row.visibility, row.change])).toEqual([
      ['admins', [{ field: 'telemetry.linkAnalyticsToAccount', before: false, after: true }]],
      ['admins', [{ field: 'telemetry.linkAnalyticsToAccount', before: true, after: false }]],
    ]);
  });
});

describe('who may', () => {
  it('has no MCP surface, so no agent tool can write it', () => {
    for (const capability of accountLinkCapabilities) {
      expect(Object.keys(capability.surfaces), capability.id).toEqual(['http']);
    }
  });

  it('refuses an agent before anything is read or held', async () => {
    const res = await owner.call('put', PATH).set('X-DorkOS-Agent', 'made-up-token').send({
      on: true,
    });
    expect(res.status).toBe(403);
    expect(res.body.heldActionId).toBeUndefined();
    expect(stored()).toBe(false);
  });

  it('refuses a person the front-door bar does not admit, and a program holding a key', async () => {
    const input = { on: false };
    const elsewhere = {
      personBar: personBarPassed('person'),
      request: { frontDoorOwner: false, frontDoorElsewhere: true },
    } as never;
    await expect(
      registry.invoke('telemetry.set_account_link', input, elsewhere)
    ).rejects.toMatchObject({ payload: { code: 'TELEMETRY_DESTINATION_FRONT_DOOR' } });
    await expect(
      registry.invoke('telemetry.set_account_link', input, {
        personBar: personBarPassed('program'),
      })
    ).rejects.toMatchObject({ payload: { code: 'TELEMETRY_DESTINATION_PERSON_ONLY' } });
    expect(audit).not.toHaveBeenCalled();
  });

  it('refuses a change from the network', async () => {
    const res = await owner.call('put', PATH, 'lan').send({ on: false });
    expect(res.status).toBe(403);
  });
});

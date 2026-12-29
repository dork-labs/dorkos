/**
 * From the network, the owner may lower a connection's power, never raise it
 * (DOR-4977, Security t2d 12-04). Real routes, real sign-ins, the real `/api`
 * chain with its network list, reached on the network listener.
 *
 * - Each lowering write runs for the owner's own sign-in on a device they let
 *   run agents, and is refused `not_from_network` from a device they did not,
 *   before any service runs.
 * - Every raise, and disconnecting, stays refused even from an allowed device.
 * - Writes back: Off runs, On is refused. Whether a write raises is worked out
 *   on the server from the parsed body, never from a flag the client sends.
 * - The gate matrix: every other kind of caller gains nothing, and a copied
 *   cookie gets no more than the device it was copied from.
 */
import { noopLogger } from '@dorkos/shared/logger';
import { eq, session } from '@dorkos/db';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../env.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { connectionAccountDomain } from '../../services/connectors/owner-accounts/owner-account-capabilities.js';
import { connectionManagementDomain } from '../../services/connectors/resources/owner-management-capabilities.js';
import { connectionAllowanceDomain } from '../../services/connectors/owner-access/agent-allowance-capabilities.js';
import { connectionEventDomain } from '../../services/connectors/events/owner-event-capabilities.js';
import {
  connectionAccessDomain,
  type ConnectionAccessDeps,
} from '../../services/connectors/owner-access/owner-access-capabilities.js';
import type { ConnectionOwnerDeps } from '../../services/connectors/resources/owner-capabilities.js';
import { NOT_FROM_THIS_DEVICE } from '../../services/connectors/resources/owner-refusals.js';
import { NETWORK_RAISE_REFUSAL } from '../../services/core/auth/sessions/network-raise-guard.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createConnectorEventsRoutes } from '../connector-events.js';
import { managedCloudRefusalCode } from '../managed-cloud-error.js';
import { withOwnerDoors } from './connector-owner-doors.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

/** What a held device reads. */
const NETWORK_OWNER_LOWERS_REFUSAL = NOT_FROM_THIS_DEVICE.detail;

const OWNER = { kind: 'local_install', installationId: 'northwind-install' } as const;
const ORIGIN = `http://localhost:${env.DORKOS_PORT}`;
const C = '/api/connectors/connections/connection-a';

const lifecycle = {
  rename: vi.fn(),
  remove: vi.fn(),
  disconnect: vi.fn(),
  pause: vi.fn(async () => ({ connectionId: 'connection-a', lifecycle: 'paused' })),
};
const exclusions = {
  leaveOut: vi.fn(async () => ({
    connectionId: 'connection-a',
    agentId: 'agent-a',
    excluded: true,
    changed: true,
  })),
  letBackIn: vi.fn(),
};
const reconciliation = {
  preview: vi.fn(),
  apply: vi.fn(),
  revokeEveryAgent: vi.fn(async () => ({ connectionId: 'connection-a', revokedCount: 1 })),
};
const allowances = {
  list: vi.fn(() => []),
  allow: vi.fn(),
  stop: vi.fn(async () => ({
    connectionId: 'connection-a',
    agentId: 'agent-a',
    scope: 'linear-issues',
    teams: [],
    allowed: false,
    changed: true,
  })),
};
const writesBack = {
  readWritesBack: vi.fn(() => ({ supported: true })),
  setWritesBack: vi.fn((_owner: unknown, connectionId: string, on: boolean) => ({
    change: {
      connectionId,
      writesBackUnasked: on,
      writesBackAttestedAt: null,
      supported: true,
      changed: true,
    },
    connection: { id: connectionId, toolkit: 'linear', label: 'Northwind' },
  })),
};
const events = {
  store: {
    get: vi.fn(() => ({ id: 'subscription-a', scopeVersion: 1 })),
    list: vi.fn(),
    connection: vi.fn(() => ({ providerInstanceId: 'provider-a', mode: 'byo' })),
  },
  subscriptions: { discover: vi.fn(), remove: vi.fn(async () => undefined) },
  grants: { approve: vi.fn() },
  settings: { describe: vi.fn(), configure: vi.fn() },
  managed: { reconcile: vi.fn(async () => false) },
};

/** Who is the owner, as the account-decision bar asks: flipped off to stand in for a member. */
let signedInIsOwner = true;
const bar = {
  resolveOwner: () => OWNER,
  loginEnabled: () => true,
  trustedOrigins: () => [ORIGIN],
  isAccountOwner: () => signedInIsOwner,
};
const deps = {
  registry: { migrationHealth: () => ({ status: 'ready', migrated: false }) },
  lifecycle,
  exclusions,
  reconciliation,
  allowances,
  writesBack,
  ...bar,
};

const owner = frontDoorStepUpHarness(() => {
  const registry = composeRegistry(
    [
      connectionAccountDomain,
      connectionManagementDomain,
      connectionAllowanceDomain,
      connectionEventDomain,
      connectionAccessDomain,
    ],
    {
      logger: noopLogger,
      connectionOwnerDeps: {
        cloudRefusalCode: managedCloudRefusalCode,
        ...deps,
        events,
      } as unknown as ConnectionOwnerDeps,
      connectionAccessDeps: deps as unknown as ConnectionAccessDeps,
    }
  );
  return [
    ...withOwnerDoors(createConnectorEventsRoutes, deps, {
      events,
    } as unknown as Partial<ConnectionOwnerDeps>),
    {
      path: '/api/capabilities',
      routes: createCapabilitiesInvokeRoutes(registry, { accountDecision: deps }),
    },
  ];
});

/** The session token a cookie carries, as the database stores it. */
function tokenOf(cookie: string): string {
  const pair = cookie.split('; ').find((part) => part.includes('session_token='))!;
  return decodeURIComponent(pair.split('=')[1]!).split('.')[0]!;
}

// The `lan` sign-in is the owner's phone, let run agents; `lan-other` is a laptop that was not.
beforeAll(() => {
  owner
    .db()
    .update(session)
    .set({ networkAgentTurnsAt: new Date() })
    .where(eq(session.token, tokenOf(owner.currentCookie('lan'))))
    .run();
});
beforeEach(() => {
  vi.clearAllMocks();
  signedInIsOwner = true;
});

type Method = 'post' | 'put' | 'delete';
/** Each lowering write: its door, its body, the service it runs and its success status. */
const LOWERS: [string, Method, string, object | undefined, () => unknown, number][] = [
  ['pause', 'post', `${C}/pause`, undefined, () => lifecycle.pause, 200],
  [
    'leave an agent out',
    'put',
    `${C}/exclusions/agent-a`,
    undefined,
    () => exclusions.leaveOut,
    200,
  ],
  [
    'stop the every-agent share',
    'delete',
    `${C}/every-agent`,
    undefined,
    () => reconciliation.revokeEveryAgent,
    200,
  ],
  [
    'take back an agent’s yes',
    'delete',
    `${C}/agent-allowances/agent-a`,
    undefined,
    () => allowances.stop,
    200,
  ],
  [
    'remove an event subscription',
    'delete',
    `${C}/events/subscriptions/subscription-a`,
    undefined,
    () => events.subscriptions.remove,
    204,
  ],
  [
    'turn writes back off',
    'put',
    `${C}/writes-back`,
    { writesBackUnasked: false },
    () => writesBack.setWritesBack,
    200,
  ],
];

/** Send one lowering write from the network on `cookie`'s device. */
function lower(method: Method, url: string, body: object | undefined, other = false) {
  const req = owner.call(method, url, 'lan', other);
  return body ? req.send(body) : req;
}

describe('a lowering write from the network', () => {
  it.each(LOWERS)('%s runs from a device let run agents', async (_n, m, url, body, svc, status) => {
    const res = await lower(m, url, body);
    expect(res.status).toBe(status);
    expect(svc()).toHaveBeenCalledOnce();
  });

  it.each(LOWERS)('%s is refused from a held device', async (_n, m, url, body, svc) => {
    const res = await lower(m, url, body, true);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      code: 'not_from_network',
      detail: NETWORK_OWNER_LOWERS_REFUSAL,
    });
    expect(svc()).not.toHaveBeenCalled();
  });
});

describe('the owner-lowers rule on the moved pause', () => {
  it('refuses a pause from a held device on the REST path', async () => {
    const res = await owner.call('post', `${C}/pause`, 'lan', true);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      code: 'not_from_network',
      detail: NETWORK_OWNER_LOWERS_REFUSAL,
    });
    expect(lifecycle.pause).not.toHaveBeenCalled();
  });

  it('refuses a pause from a held device on /invoke', async () => {
    const res = await owner
      .call('post', '/api/capabilities/connectors.pause_connection/invoke', 'lan', true)
      .send({ connectionId: 'connection-a' });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      code: 'not_from_network',
      detail: NETWORK_OWNER_LOWERS_REFUSAL,
    });
    expect(lifecycle.pause).not.toHaveBeenCalled();
  });

  it('refuses removing an app’s updates from a held device on the REST path', async () => {
    const res = await owner.call('delete', `${C}/events/subscriptions/subscription-a`, 'lan', true);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      code: 'not_from_network',
      detail: NETWORK_OWNER_LOWERS_REFUSAL,
    });
    expect(events.subscriptions.remove).not.toHaveBeenCalled();
  });

  it('refuses removing an app’s updates from a held device on /invoke', async () => {
    const res = await owner
      .call('post', '/api/capabilities/connectors.remove_event_subscription/invoke', 'lan', true)
      .send({ connectionId: 'connection-a', subscriptionId: 'subscription-a' });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      code: 'not_from_network',
      detail: NETWORK_OWNER_LOWERS_REFUSAL,
    });
    expect(events.subscriptions.remove).not.toHaveBeenCalled();
  });

  it('refuses turning writes back off from a held device on the REST path', async () => {
    const res = await lower('put', `${C}/writes-back`, { writesBackUnasked: false }, true);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      code: 'not_from_network',
      detail: NETWORK_OWNER_LOWERS_REFUSAL,
    });
    expect(writesBack.setWritesBack).not.toHaveBeenCalled();
  });

  it('refuses turning writes back off from a held device on /invoke, and runs it from an allowed one', async () => {
    const off = (other: boolean) =>
      owner
        .call('post', '/api/capabilities/connectors.set_writes_back/invoke', 'lan', other)
        .send({ connectionId: 'connection-a', change: { writesBackUnasked: false } });
    const held = await off(true);
    expect(held.status).toBe(403);
    expect(held.body).toMatchObject({
      code: 'not_from_network',
      detail: NETWORK_OWNER_LOWERS_REFUSAL,
    });
    expect(writesBack.setWritesBack).not.toHaveBeenCalled();
    expect((await off(false)).status).toBe(200);
    expect(writesBack.setWritesBack).toHaveBeenCalledOnce();
  });

  it('keeps the mount’s lowers-power check on /invoke too', async () => {
    const res = await owner
      .call('post', '/api/capabilities/connectors.leave_agent_out/invoke', 'lan', true)
      .send({ connectionId: 'connection-a', agentId: 'agent-a' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('not_from_network');
    expect(exclusions.leaveOut).not.toHaveBeenCalled();
  });
});

describe('a raise from the network, even from a device let run agents', () => {
  it.each([
    ['connect an account', 'post', '/api/connectors/connections', { toolkit: 'gmail' }],
    ['turn one back on', 'post', `${C}/resume`, {}],
    ['sign one back in', 'post', `${C}/reconnect`, {}],
    ['let an agent back in', 'delete', `${C}/exclusions/agent-a`, undefined],
    ['give an agent a yes', 'put', `${C}/agent-allowances/agent-a`, { scope: 'linear-issues' }],
    ['send an app’s updates to an agent', 'post', `${C}/events/subscriptions`, {}],
    ['save a signing secret', 'put', `${C}/events/source`, {}],
    ['disconnect', 'delete', C, undefined],
    ['rename', 'patch', C, { label: 'Renamed' }],
    ['remove from the list', 'delete', `${C}/listing`, undefined],
  ] as const)('%s is refused not_from_network', async (_name, method, url, body) => {
    const req = owner.call(method, url, 'lan');
    const res = await (body ? req.send(body) : req);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('not_from_network');
    expect(res.body.heldActionId).toBeUndefined();
  });

  it('turning writes back on is refused, and nothing is stored', async () => {
    const res = await lower('put', `${C}/writes-back`, {
      writesBackUnasked: true,
      confirmsNoOutsideSync: true,
    });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'not_from_network', detail: NETWORK_RAISE_REFUSAL });
    expect(res.body.heldActionId).toBeUndefined();
    const invoked = await owner
      .call('post', '/api/capabilities/connectors.set_writes_back/invoke', 'lan')
      .send({
        connectionId: 'connection-a',
        change: { writesBackUnasked: true, confirmsNoOutsideSync: true },
      });
    expect(invoked.status).toBe(403);
    expect(invoked.body).toMatchObject({ code: 'not_from_network', detail: NETWORK_RAISE_REFUSAL });
    expect(writesBack.setWritesBack).not.toHaveBeenCalled();
  });

  it('reads the raise from the parsed body, never a flag the client adds', async () => {
    const res = await lower('put', `${C}/writes-back`, {
      writesBackUnasked: true,
      confirmsNoOutsideSync: true,
      raises: false,
    });
    expect(res.status).not.toBe(200);
    expect(writesBack.setWritesBack).not.toHaveBeenCalled();
    const unreadable = await lower('put', `${C}/writes-back`, { writesBackUnasked: 'on' });
    expect(unreadable.status).toBe(400);
    expect(writesBack.setWritesBack).not.toHaveBeenCalled();
  });
});

describe('the gate matrix for the lowering writes, from the network', () => {
  const pause = () => owner.call('post', `${C}/pause`, 'lan');

  it.each([
    ['an agent beside the owner’s cookie', () => pause().set('X-DorkOS-Agent', 'agent-a')],
    ['an approval token', () => pause().set('X-DorkOS-Approval', 'made-up-token')],
    ['an API key', () => pause().set('Authorization', 'Bearer made-up-key')],
    ['a page on another site', () => pause().set('Origin', 'https://elsewhere.example.test')],
    ['nobody signed in', () => pause().set('Cookie', '')],
  ])('refuses %s, before anything runs', async (_who, send) => {
    const res = await send();
    expect([401, 403]).toContain(res.status);
    expect(lifecycle.pause).not.toHaveBeenCalled();
  });

  it('refuses a signed-in member who is not the owner', async () => {
    signedInIsOwner = false;
    const res = await pause();
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('owner_only');
    expect(lifecycle.pause).not.toHaveBeenCalled();
  });

  it('gives a copied cookie on another device no more than the device it came from', async () => {
    const other = { 'User-Agent': 'Made-up Browser on another laptop' };
    // The allowed phone's cookie, copied: the same lowering, and still no raise.
    const lowered = await pause().set(other);
    expect(lowered.status).toBe(200);
    const raised = await owner.call('post', `${C}/resume`, 'lan').set(other).send({});
    expect(raised.status).toBe(403);
    const on = await lower('put', `${C}/writes-back`, {
      writesBackUnasked: true,
      confirmsNoOutsideSync: true,
    }).set(other);
    expect(on.status).toBe(403);
    expect(writesBack.setWritesBack).not.toHaveBeenCalled();
    // The held laptop's cookie, copied: held wherever it is used, since the hold is the sign-in's.
    const held = await owner.call('post', `${C}/pause`, 'lan', true).set(other);
    expect(held.status).toBe(403);
    expect(held.body.detail).toBe(NETWORK_OWNER_LOWERS_REFUSAL);
    expect(lifecycle.pause).toHaveBeenCalledOnce();
  });

  it('keeps the owner at this computer and on their tunnel as before', async () => {
    expect((await owner.call('post', `${C}/pause`)).status).toBe(200);
    expect((await owner.call('post', `${C}/pause`, 'own-tunnel')).status).toBe(200);
  });
});

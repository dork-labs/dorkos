/**
 * @vitest-environment node
 *
 * The computer record's doors on the real mount (spec `space-computer-contract`
 * §8, W5): who reads which fields is decided from `context.caller` alone, by
 * an allow-list (a caller the server names as no person, or as a peer, reads
 * the narrow view); the rename is a person's only, on every door and
 * in-process; and the list pages and leaves unlinked computers out unless
 * asked.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Hono, type MiddlewareHandler } from 'hono';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createTestDb } from '@dorkos/test-utils/db';
import { spaceComputerAgents, type Db } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { PERSON_ONLY_CODE } from '@dorkos/shared/capabilities';
import {
  SPACE_COMPUTER_PERSON_FIELDS,
  SPACE_COMPUTER_SHARED_FIELDS,
} from '@dorkos/shared/space-computers';
import {
  composeRegistry,
  initCapabilityTierGate,
  initPermissionGate,
  resetCapabilityTierGate,
  resetPermissionGate,
  type CapabilityDeps,
} from '../../core/capabilities/index.js';
import { ApprovalService } from '../../core/approvals/index.js';
import { APPROVAL_TOKEN_HEADER } from '../../core/capabilities/approval-wording.js';
import { initAuth } from '../../core/auth/index.js';
import { initConfigManager } from '../../core/config-manager.js';
import type { AgentIdentity } from '../../core/agent-identity/index.js';
import type { ApiEnv } from '../../../http/api-chain.js';
import { honoGroupListener } from '../../../http/__tests__/hono-group-listener.js';
import { createCapabilityHttpRoutes } from '../../../routes/capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../../../routes/capabilities-invoke.js';
import { installSpaceComputerStore, readComputerPresenceFrom } from '../index.js';
import { SpaceComputerStore } from '../record-store.js';
import { spaceComputersDomain } from '../space-computer-capabilities.js';
import {
  defineCapability,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import { resetAgentPathLookup, setAgentPathLookup } from '../../mesh/agent-path-lookup.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../core/agent-identity/__tests__/agent-home-fixture.js';
import { z } from 'zod';

const target = swappableServer();
const AGENT_ID = '01JAGENTAAAAAAAAAAAAAAAAAA';

let db: Db;
let home: string;
let store: SpaceComputerStore;

beforeEach(() => {
  db = createTestDb();
  home = mkdtempSync(join(tmpdir(), 'dorkos-space-computer-doors-'));
  initConfigManager(home);
  initAuth(db, home);
  initCapabilityTierGate({ approvals: new ApprovalService(createTestDb()) });
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => undefined,
  });
  store = installSpaceComputerStore(db);
  // The agent's folder is a registered home and Mesh knows its id, so its token
  // makes a real agent caller, as at boot.
  registerTestHomes(['/projects/scout']);
  setAgentPathLookup({
    getByPath: (p) => (p === '/projects/scout' ? { id: AGENT_ID } : undefined),
  });
});
afterEach(() => {
  readComputerPresenceFrom(null);
  resetAgentPathLookup();
  clearTestHomes();
  resetPermissionGate();
  resetCapabilityTierGate();
  rmSync(home, { recursive: true, force: true });
});

/** A read that answers who the server says is calling, so no row turns into "none" unseen. */
const probeDomain: CapabilityDomain = {
  name: 'probe',
  capabilities: [
    defineCapability({
      id: 'probe.caller',
      title: 'Who is calling',
      description: 'Answers the caller kind the server worked out.',
      tier: 'observe',
      area: null,
      areaNote: 'a test probe',
      input: z.object({}),
      output: z.object({ kind: z.string() }),
      surfaces: { http: { method: 'get', path: '/api/probe-caller' } },
      invoke: async (_deps, _input, context) => ({ kind: context?.caller?.kind ?? 'none' }),
    }),
  ],
};

/** The domain, and the probe, composed as boot composes them. */
function compose() {
  return composeRegistry([spaceComputersDomain, probeDomain], {
    logger: noopLogger,
  } as unknown as CapabilityDeps);
}

/** Serve the domain and the probe on their REST paths and on `/invoke`. */
function serve(before?: MiddlewareHandler<ApiEnv>) {
  const capabilities = [...spaceComputersDomain.capabilities, ...probeDomain.capabilities];
  const registry = compose();
  const routes = new Hono<ApiEnv>();
  routes.route('/', createCapabilityHttpRoutes({ registry: () => registry, capabilities }));
  routes.route('/api/capabilities', createCapabilitiesInvokeRoutes(registry));
  return target.mount(honoGroupListener({ path: '/', routes }, before ? { before } : {}));
}

/** An agent the chain verified. */
const asAgent: MiddlewareHandler<ApiEnv> = async (c, next) => {
  const identity: AgentIdentity = {
    agentPath: '/projects/scout',
    displayName: 'Scout',
    createdAt: new Date().toISOString(),
  };
  c.set('agentIdentity', identity);
  await next();
};

/** A program: a per-user key the gate verified. */
const asProgram: MiddlewareHandler<ApiEnv> = async (c, next) => {
  c.set('user', {
    userId: 'acct_owner',
    credential: 'api-key',
    credentialId: 'key-1',
    sessionId: 's',
    route: 'local',
  } as never);
  await next();
};

/** An agent token whose folder no registered agent holds: the door names no caller. */
const asUnknownAgent: MiddlewareHandler<ApiEnv> = async (c, next) => {
  c.set('agentIdentity', {
    agentPath: '/projects/nobody',
    displayName: 'Nobody',
    createdAt: new Date().toISOString(),
  });
  await next();
};

/** A peer: the seeded legacy MCP key the gate verified. */
const asPeer: MiddlewareHandler<ApiEnv> = async (c, next) => {
  c.set('user', {
    userId: 'acct_owner',
    credential: 'api-key',
    credentialId: 'legacy-1',
    legacyMcpKey: true,
    sessionId: 's',
    route: 'local',
  } as never);
  await next();
};

/** A linked computer with one agent placed on it. */
function seed() {
  const own = store.ensureOwn({ name: 'Home', installHostHash: null });
  const box = store.createLinked({
    channelComputerId: 'box-1',
    name: 'Box',
    kind: 'added',
    cloudComputerId: null,
    linkedBy: 'acct_owner',
    made: 'linked',
  });
  db.insert(spaceComputerAgents)
    .values({ agentId: AGENT_ID, hostId: box.id, placedAt: '2026-12-01T00:00:00.000Z' })
    .run();
  return { own, box };
}

const PERSON_KEYS = [...SPACE_COMPUTER_SHARED_FIELDS, ...SPACE_COMPUTER_PERSON_FIELDS].sort();

describe('who reads which fields', () => {
  /** The caller kind the server works out for a request this listener serves. */
  const kindOf = async (listener: ReturnType<typeof serve>) =>
    (await request(listener).get('/api/probe-caller').expect(200)).body.kind;

  it('answers a person on the REST path with every field', async () => {
    const { box } = seed();
    const listener = serve();
    expect(await kindOf(listener)).toBe('person');
    const res = await request(listener).get(`/api/space-computers/${box.id}`).expect(200);
    expect(Object.keys(res.body).sort()).toEqual(PERSON_KEYS);
    expect(res.body).toMatchObject({
      hostId: box.id,
      kind: 'added',
      channelComputerId: 'box-1',
      linkedBy: 'acct_owner',
      events: [{ code: 'linked', at: expect.any(String) }],
      agents: [{ agentId: AGENT_ID, placedAt: '2026-12-01T00:00:00.000Z' }],
    });
  });

  it('answers a person through /invoke with every field', async () => {
    const { box } = seed();
    serve();
    const probe = await request(target.server)
      .post('/api/capabilities/probe.caller/invoke')
      .send({})
      .expect(200);
    expect((probe.body.result ?? probe.body).kind).toBe('person');
    const res = await request(target.server)
      .post('/api/capabilities/space-computers.get/invoke')
      .send({ hostId: box.id })
      .expect(200);
    const body = (res.body.result ?? res.body) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(PERSON_KEYS);
  });

  it.each([
    ['an agent', asAgent, 'agent'],
    ['a program key', asProgram, 'program'],
  ])('answers %s with the shared fields only, the others absent', async (_label, before, kind) => {
    const { box } = seed();
    const listener = serve(before);
    expect(await kindOf(listener)).toBe(kind);
    const res = await request(listener).get(`/api/space-computers/${box.id}`).expect(200);
    expect(Object.keys(res.body).sort()).toEqual([...SPACE_COMPUTER_SHARED_FIELDS].sort());
    for (const field of SPACE_COMPUTER_PERSON_FIELDS) expect(res.body).not.toHaveProperty(field);
  });

  it('answers an agent through /invoke with the shared fields only', async () => {
    const { box } = seed();
    serve(asAgent);
    const probe = await request(target.server)
      .post('/api/capabilities/probe.caller/invoke')
      .send({})
      .expect(200);
    expect((probe.body.result ?? probe.body).kind).toBe('agent');
    const res = await request(target.server)
      .post('/api/capabilities/space-computers.list/invoke')
      .send({})
      .expect(200);
    const body = (res.body.result ?? res.body) as { computers: Record<string, unknown>[] };
    const view = body.computers.find((one) => one.hostId === box.id)!;
    for (const field of SPACE_COMPUTER_PERSON_FIELDS) expect(view).not.toHaveProperty(field);
  });

  it('answers a call with no caller, in-process, with the shared fields only', async () => {
    const { box } = seed();
    const registry = compose();
    expect(await registry.invoke('probe.caller', {})).toEqual({ kind: 'none' });
    const view = (await registry.invoke('space-computers.get', { hostId: box.id })) as object;
    expect(Object.keys(view).sort()).toEqual([...SPACE_COMPUTER_SHARED_FIELDS].sort());
  });

  it('leaves the home’s own channel id out, never empty', async () => {
    const { own } = seed();
    const res = await request(serve()).get(`/api/space-computers/${own.id}`).expect(200);
    expect(res.body).not.toHaveProperty('channelComputerId');
    expect(res.body).toMatchObject({ kind: 'own', linkedBy: null, agents: [] });
  });
});

describe('callers the server names as no person', () => {
  /** Each door's caller, and the headers its request carries. */
  const CALLERS = [
    ['an agent token that does not resolve', asUnknownAgent, {}, 'none'],
    // A retry of a held call: the approval binds to the call, not to who carries it.
    ['an approval token', undefined, { [APPROVAL_TOKEN_HEADER]: 'made-up-approval' }, 'none'],
    ['a peer credential', asPeer, {}, 'peer'],
  ] as const;

  it.each(CALLERS)('reads %s the shared fields only', async (_label, before, headers, kind) => {
    const { box } = seed();
    const listener = serve(before);
    const probe = await request(listener).get('/api/probe-caller').set(headers).expect(200);
    expect(probe.body.kind).toBe(kind);
    const res = await request(listener)
      .get(`/api/space-computers/${box.id}`)
      .set(headers)
      .expect(200);
    expect(Object.keys(res.body).sort()).toEqual([...SPACE_COMPUTER_SHARED_FIELDS].sort());
    expect(store.get(box.id)).toEqual(box);
  });

  it.each(CALLERS)('refuses %s a rename, writing nothing', async (_label, before, headers) => {
    const { box } = seed();
    const res = await request(serve(before))
      .patch(`/api/space-computers/${box.id}`)
      .set(headers)
      .send({ name: 'Mine' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('person_only');
    expect(store.get(box.id)).toEqual(box);
  });

  it('refuses an in-process rename with no person pass, writing nothing', async () => {
    const { box } = seed();
    await expect(
      compose().invoke('space-computers.rename', { hostId: box.id, name: 'Mine' })
    ).rejects.toMatchObject({ payload: { code: PERSON_ONLY_CODE } });
    expect(store.get(box.id)).toEqual(box);
  });
});

describe('the list', () => {
  it('pages newest linked first and leaves unlinked computers out unless asked', async () => {
    const { own, box } = seed();
    const gone = store.createLinked({
      channelComputerId: 'box-2',
      name: 'Old box',
      kind: 'added',
      cloudComputerId: null,
      linkedBy: null,
      made: 'linked',
    });
    store.markUnlinked(gone.id);
    const listener = serve();
    const first = await request(listener).get('/api/space-computers?limit=1').expect(200);
    expect(first.body.computers.map((c: { hostId: string }) => c.hostId)).toEqual([box.id]);
    const next = await request(listener)
      .get(`/api/space-computers?limit=5&cursor=${encodeURIComponent(first.body.nextCursor)}`)
      .expect(200);
    expect(next.body).toMatchObject({ nextCursor: null });
    expect(next.body.computers.map((c: { hostId: string }) => c.hostId)).toEqual([own.id]);
    const all = await request(listener)
      .get('/api/space-computers?includeUnlinked=true')
      .expect(200);
    expect(all.body.computers).toHaveLength(3);
    const none = await request(listener)
      .get('/api/space-computers?includeUnlinked=false')
      .expect(200);
    expect(none.body.computers).toHaveLength(2);
  });

  it('answers 404 for an id this space has no record of', async () => {
    const res = await request(serve()).get('/api/space-computers/01JZZZZZZZZZZZZZZZZZZZZZZZ');
    expect(res.status).toBe(404);
  });
});

describe('the rename', () => {
  it('lets a person rename, answering the whole record with the event', async () => {
    const { box } = seed();
    const res = await request(serve())
      .patch(`/api/space-computers/${box.id}`)
      .send({ name: 'Garage box' })
      .expect(200);
    expect(res.body).toMatchObject({ name: 'Garage box', channelComputerId: 'box-1' });
    expect(res.body.events[0].code).toBe('renamed');
  });

  it('refuses a name past the wire’s bounds', async () => {
    const { box } = seed();
    const listener = serve();
    for (const name of ['', 'x'.repeat(65), ' padded', 'a\u0007b']) {
      const res = await request(listener).patch(`/api/space-computers/${box.id}`).send({ name });
      expect(res.status).toBe(400);
    }
    expect(store.get(box.id)?.name).toBe('Box');
  });

  it.each([
    ['an agent on the REST path', asAgent, 'rest'],
    ['an agent through /invoke', asAgent, 'invoke'],
    ['a program key', asProgram, 'rest'],
  ] as const)('refuses %s, writing nothing', async (_label, before, door) => {
    const { box } = seed();
    const listener = serve(before);
    const res =
      door === 'rest'
        ? await request(listener).patch(`/api/space-computers/${box.id}`).send({ name: 'Mine' })
        : await request(listener)
            .post('/api/capabilities/space-computers.rename/invoke')
            .send({ hostId: box.id, name: 'Mine' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('person_only');
    expect(store.get(box.id)?.name).toBe('Box');
  });
});

describe('presence', () => {
  it.each([
    ['a person', undefined],
    ['an agent', asAgent],
  ] as const)(
    'tells %s whether each computer is present, and when it was last heard',
    async (_label, before) => {
      const { own, box } = seed();
      const listener = serve(before);
      // Before the channel's presence is handed over: the home is present, nothing else is.
      let res = await request(listener).get('/api/space-computers').expect(200);
      const present = (hostId: string) =>
        res.body.computers.find((c: { hostId: string }) => c.hostId === hostId);
      expect(present(own.id)).toMatchObject({ present: true });
      expect(present(box.id)).toMatchObject({ present: false, lastSeenAt: null });

      readComputerPresenceFrom({
        present: (channel) => channel === 'box-1',
        lastHeardAt: (channel) => (channel === 'box-1' ? '2026-12-01T10:00:00.000Z' : null),
      });
      res = await request(listener).get('/api/space-computers').expect(200);
      expect(present(box.id)).toMatchObject({
        present: true,
        lastSeenAt: '2026-12-01T10:00:00.000Z',
      });
    }
  );
});

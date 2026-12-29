/**
 * The agent registry's doors on the capability mount (DOR-4978): every change
 * to the registry, and the denied-folder list, refuse an agent and a program
 * before anything is read or changed; the reads an agent may make leave out
 * another agent's private fields, and keep its own (DOR-5300).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import type { MiddlewareHandler } from 'hono';
import type { MeshCore } from '@dorkos/mesh';

import { capabilityGroup } from '../../../http/__tests__/capability-group.js';
import { honoGroupListener } from '../../../http/__tests__/hono-group-listener.js';
import type { ApiEnv } from '../../../http/api-chain.js';
import type { AgentIdentity } from '../../../services/core/agent-identity/agent-identity-service.js';
import { meshDomain } from '../../../services/mesh/doors/mesh-capabilities.js';
import { meshRefusal } from '../../../services/mesh/doors/mesh-refusals.js';
import { toolRefusalProblem } from '../../capability-refusals.js';
import { createMeshRoutes } from '../../mesh.js';
import {
  createMockMeshCore,
  fixtureServer,
  fixtureTarget,
  useLoginOffConfig,
  type MockMeshCore,
} from './mesh.fixtures.js';
import { meshDoorPorts } from './mesh-read-views.js';
import { useProgramKeys } from '../../../http/__tests__/program-keys.js';

useLoginOffConfig();

/** Two agents: Scout, whose identity a test may present, and Ranger. */
const SCOUT = {
  id: 'agent-scout',
  name: 'scout',
  runtime: 'claude-code' as const,
  registeredAt: '2026-11-01T00:00:00.000Z',
  persona: 'Scout’s own instructions.',
  conventions: { soul: true },
  permissions: { areas: { agents: 'allowed' } },
  mcpServers: [{ name: 'notes' }],
  workspace: { mode: 'home' },
};
const RANGER = { ...SCOUT, id: 'agent-ranger', name: 'ranger', persona: 'Ranger’s instructions.' };
const HOMES: Record<string, string> = {
  'agent-scout': '/projects/scout',
  'agent-ranger': '/projects/ranger',
};
const AS_SCOUT: AgentIdentity = {
  agentPath: '/projects/scout',
  displayName: 'Scout',
  createdAt: '2026-11-25T00:00:00.000Z',
};
const PRIVATE = ['persona', 'conventions', 'permissions', 'mcpServers', 'workspace', 'projectPath'];

let meshCore: MockMeshCore & Record<string, ReturnType<typeof vi.fn>>;

/**
 * Serve the doors, then the hand routes, as the app mounts them, standing in
 * for the chain having resolved `identity` when given.
 */
function serve(identity?: AgentIdentity): void {
  const before: MiddlewareHandler<ApiEnv> = async (c, next) => {
    if (identity) c.set('agentIdentity', identity);
    await next();
  };
  fixtureTarget.mount(
    honoGroupListener(
      [
        capabilityGroup(meshDomain, {
          meshDeps: { meshCore: meshCore as unknown as MeshCore, ...meshDoorPorts },
        }),
        {
          path: '/api/mesh',
          routes: createMeshRoutes({ meshCore: meshCore as unknown as MeshCore }),
        },
      ],
      { before }
    )
  );
}

beforeEach(() => {
  meshCore = {
    ...createMockMeshCore(),
    getTopology: vi.fn(() => ({
      callerNamespace: '*',
      namespaces: [
        {
          namespace: 'projects',
          agentCount: 2,
          agents: [
            { ...SCOUT, projectPath: '/projects/scout' },
            { ...RANGER, projectPath: '/projects/ranger' },
          ],
        },
      ],
      accessRules: [],
    })),
    getAgentAccess: vi.fn(() => [SCOUT, RANGER]),
    allowCrossNamespace: vi.fn(),
    denyCrossNamespace: vi.fn(),
  } as typeof meshCore;
  meshCore.get.mockImplementation((id: string) => [SCOUT, RANGER].find((a) => a.id === id));
  meshCore.getProjectPath.mockImplementation((id: string) => HOMES[id]);
  meshCore.listWithHealth.mockReturnValue([SCOUT, RANGER]);
  meshCore.listWithPaths.mockReturnValue([
    { id: SCOUT.id, name: SCOUT.name, projectPath: HOMES['agent-scout'] },
    { id: RANGER.id, name: RANGER.name, projectPath: HOMES['agent-ranger'] },
  ]);
});

/** Every person-only door, as a request. */
const PERSON_DOORS = [
  () => request(fixtureServer).get('/api/mesh/denied'),
  () => request(fixtureServer).post('/api/mesh/agents').send({ path: '/projects/new' }),
  () => request(fixtureServer).delete('/api/mesh/agents/agent-ranger'),
  () => request(fixtureServer).delete('/api/mesh/agents/agent-ranger/data'),
  () => request(fixtureServer).post('/api/mesh/denied').send({ path: '/projects/new' }),
  () => request(fixtureServer).delete('/api/mesh/denied?path=/projects/new'),
  () =>
    request(fixtureServer)
      .put('/api/mesh/topology/access')
      .send({ sourceNamespace: '*', targetNamespace: '*', action: 'allow' }),
];

// The gate verifies a presented key in every posture (DOR-5313): these are live keys.
useProgramKeys([{ bearer: 'some-key', keyId: 'key-some-key', userId: 'user-program' }]);

describe('a person’s registry doors', () => {
  it('refuse an agent on every door, before anything is read or changed', async () => {
    serve(AS_SCOUT);
    for (const door of PERSON_DOORS) {
      const res = await door().set('X-DorkOS-Agent', 'scout-token');
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('person_only');
    }
    for (const fn of Object.values(meshCore)) expect(fn).not.toHaveBeenCalled();
  });

  it('name the tool an agent uses instead, where there is one', async () => {
    serve(AS_SCOUT);
    const deny = await request(fixtureServer)
      .post('/api/mesh/denied')
      .set('X-DorkOS-Agent', 'scout-token')
      .send({ path: '/projects/new' });
    expect(deny.body.detail).toBe('Agents hide a folder from discovery with mesh_deny.');
    const remove = await request(fixtureServer)
      .delete('/api/mesh/agents/agent-ranger')
      .set('X-DorkOS-Agent', 'scout-token');
    expect(remove.body.detail).toMatch(/mesh_unregister\.$/);
  });

  it('refuse a program: a call with an Authorization header is not a person', async () => {
    serve();
    for (const door of PERSON_DOORS) {
      const res = await door().set('Authorization', 'Bearer some-key');
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('person_only');
    }
    for (const fn of Object.values(meshCore)) expect(fn).not.toHaveBeenCalled();
  });

  it('let the person read the denied folders and change the access rules', async () => {
    serve();
    const denied = await request(fixtureServer).get('/api/mesh/denied');
    expect(denied.status).toBe(200);
    const rule = await request(fixtureServer)
      .put('/api/mesh/topology/access')
      .send({ sourceNamespace: '*', targetNamespace: '*', action: 'deny' });
    expect(rule.status).toBe(200);
    expect(meshCore.denyCrossNamespace).toHaveBeenCalledWith('*', '*');
  });

  it('page the denied folders in the order the list keeps, newest first', async () => {
    const rows = ['/c', '/b', '/a'].map((path, i) => ({
      path,
      deniedBy: 'owner',
      deniedAt: `2026-11-2${7 - i}T00:00:00.000Z`,
    }));
    meshCore.listDenied.mockReturnValue(rows);
    serve();
    const first = await request(fixtureServer).get('/api/mesh/denied?limit=2');
    const next = encodeURIComponent(first.body.nextCursor);
    const second = await request(fixtureServer).get(`/api/mesh/denied?limit=2&cursor=${next}`);
    const paths = [...first.body.denied, ...second.body.denied].map(
      (r: { path: string }) => r.path
    );
    expect(paths).toEqual(['/c', '/b', '/a']);
    expect(second.body.nextCursor).toBeNull();
    expect((await request(fixtureServer).get('/api/mesh/denied?cursor=nope')).status).toBe(400);
  });

  it('refuse a bad icon in a fixed sentence that does not echo what was sent', () => {
    const sent = 'Invalid icon "xx". An agent\'s icon is exactly one emoji, e.g. "🔮".';
    expect(toolRefusalProblem(meshRefusal('MESH_INVALID_ICON', sent).payload)).toMatchObject({
      status: 400,
      code: 'invalid_request',
      detail: 'An agent’s icon is exactly one emoji. Omit it to have one picked.',
    });
  });
});

describe('an agent changing another agent’s details', () => {
  const asScout = { 'X-DorkOS-Agent': 'scout-token' };
  const change = (body: object) =>
    request(fixtureServer).patch('/api/mesh/agents/agent-ranger').set(asScout).send(body);

  it('reads the answer without its private fields', async () => {
    meshCore.update.mockResolvedValue({ ...RANGER, color: '#112233' });
    serve(AS_SCOUT);
    const res = await change({ color: '#112233' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: RANGER.id, color: '#112233' });
    for (const field of PRIVATE) expect(res.body).not.toHaveProperty(field);
  });

  it('is refused the switch for a person’s limits, and nothing is written', async () => {
    serve(AS_SCOUT);
    const res = await change({ conventions: { nope: false } });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('forbidden');
    expect(meshCore.update).not.toHaveBeenCalled();
  });
});

describe('the registry reads an agent may make', () => {
  /** The roster as `headers` reads it. */
  async function roster(headers: Record<string, string> = {}) {
    const res = await request(fixtureServer).get('/api/mesh/agents').set(headers);
    expect(res.status).toBe(200);
    const agents = res.body.agents as Array<Record<string, unknown>>;
    return {
      scout: agents.find((agent) => agent.id === SCOUT.id)!,
      ranger: agents.find((agent) => agent.id === RANGER.id)!,
    };
  }

  it('give the person every field', async () => {
    serve();
    const { ranger } = await roster();
    expect(ranger.persona).toBe(RANGER.persona);
    expect(ranger.permissions).toEqual(RANGER.permissions);
  });

  it('leave out another agent’s private fields, and keep the agent’s own', async () => {
    serve(AS_SCOUT);
    const { scout, ranger } = await roster({ 'X-DorkOS-Agent': 'scout-token' });
    expect(ranger.name).toBe('ranger');
    for (const field of PRIVATE) expect(ranger).not.toHaveProperty(field);
    expect(scout.persona).toBe(SCOUT.persona);
  });

  it('filter the topology the same way', async () => {
    serve(AS_SCOUT);
    const topology = await request(fixtureServer)
      .get('/api/mesh/topology')
      .set('X-DorkOS-Agent', 'scout-token');
    const agents = topology.body.namespaces[0].agents as Array<Record<string, unknown>>;
    const ranger = agents.find((agent) => agent.id === RANGER.id)!;
    for (const field of PRIVATE) expect(ranger).not.toHaveProperty(field);
    expect(agents.find((agent) => agent.id === SCOUT.id)!.persona).toBe(SCOUT.persona);
  });

  it('give the count by folder to the person, and to an agent empty', async () => {
    const status = {
      totalAgents: 2,
      activeCount: 2,
      inactiveCount: 0,
      staleCount: 0,
      unreachableCount: 0,
      byRuntime: { 'claude-code': 2 },
      byProject: { '/projects/scout': 1, '/projects/ranger': 1 },
    };
    meshCore.getStatus.mockReturnValue(status);
    serve();
    const person = await request(fixtureServer).get('/api/mesh/status');
    expect(person.body).toEqual(status);
    const agent = await request(fixtureServer)
      .get('/api/mesh/status')
      .set('X-DorkOS-Agent', 'not-a-real-token');
    expect(agent.status).toBe(200);
    expect(agent.body).toEqual({ ...status, byProject: {} });
  });

  it('treat an agent token that resolves to nobody as another agent', async () => {
    serve();
    const { scout } = await roster({ 'X-DorkOS-Agent': 'not-a-real-token' });
    for (const field of PRIVATE) expect(scout).not.toHaveProperty(field);
  });
});

describe('one agent, its reach and the folder list (DOR-5300)', () => {
  /** Each read, as `headers` reads it, and what a whole Scout and Ranger look like in it. */
  const HAND_READS = Object.entries({
    one: {
      read: async (headers: Record<string, string>) => {
        const get = (id: string) =>
          request(fixtureServer).get(`/api/mesh/agents/${id}`).set(headers);
        return [(await get(SCOUT.id)).body, (await get(RANGER.id)).body];
      },
      whole: [SCOUT, RANGER],
    },
    access: {
      read: async (headers: Record<string, string>) =>
        (await request(fixtureServer).get('/api/mesh/agents/x/access').set(headers)).body.agents,
      whole: [SCOUT, RANGER],
    },
    paths: {
      read: async (headers: Record<string, string>) =>
        (await request(fixtureServer).get('/api/mesh/agents/paths').set(headers)).body.agents,
      whole: [
        { id: SCOUT.id, projectPath: HOMES['agent-scout'] },
        { id: RANGER.id, projectPath: HOMES['agent-ranger'] },
      ],
    },
  });

  it.each(HAND_READS)(
    '%s: leaves out another agent’s private fields, and keeps the agent’s own',
    async (_name, { read, whole }) => {
      serve(AS_SCOUT);
      const [scout, ranger] = await read({ 'X-DorkOS-Agent': 'scout-token' });
      expect(ranger.id).toBe(RANGER.id);
      for (const field of PRIVATE) expect(ranger).not.toHaveProperty(field);
      expect(scout).toMatchObject(whole[0]!);
    }
  );

  it.each(HAND_READS)('%s: gives the person every field', async (_name, { read, whole }) => {
    serve();
    const [scout, ranger] = await read({});
    expect(scout).toMatchObject(whole[0]!);
    expect(ranger).toMatchObject(whole[1]!);
  });

  it.each(HAND_READS)(
    '%s: treats an agent token that resolves to nobody as another agent',
    async (_name, { read }) => {
      serve();
      const [scout] = await read({ 'X-DorkOS-Agent': 'not-a-real-token' });
      for (const field of PRIVATE) expect(scout).not.toHaveProperty(field);
    }
  );
});

describe('the one-agent reads on the mount (DOR-4978)', () => {
  it('answers `/agents/paths` with the folder list, never as an agent whose id is "paths"', async () => {
    serve();
    const res = await request(fixtureServer).get('/api/mesh/agents/paths');
    expect(res.status).toBe(200);
    expect(res.body.agents).toHaveLength(2);
    expect(meshCore.get).not.toHaveBeenCalled();
  });

  it.each([
    '/api/mesh/agents/nobody',
    '/api/mesh/agents/nobody/access',
    '/api/mesh/agents/nobody/health',
  ])('%s: an unknown agent is the 404 the hand route answered', async (path) => {
    meshCore.getAgentAccess.mockReturnValue(undefined);
    serve();
    const res = await request(fixtureServer).get(path);
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'not_found', detail: 'No agent with that id.' });
  });
});

describe('the roster, a page at a time (DOR-4982)', () => {
  // Purpose: the registry lists newest registered first; every page read in
  // turn keeps that order, and the cursor is sealed to its reader, since an
  // agent reads other agents without their private fields.
  it('keeps the newest-registered order across pages, and refuses another reader’s cursor', async () => {
    const at = (day: number) => `2026-11-0${day}T00:00:00.000Z`;
    const agents = [
      { ...RANGER, id: 'agent-b', registeredAt: at(3) },
      { ...SCOUT, id: 'agent-c', registeredAt: at(2) },
      { ...RANGER, id: 'agent-a', registeredAt: at(1) },
    ];
    meshCore.listWithHealth.mockReturnValue(agents);
    serve();
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const after: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : '';
      const page = await request(fixtureServer).get(`/api/mesh/agents?limit=1${after}`);
      ids.push(...page.body.agents.map((agent: { id: string }) => agent.id));
      cursor = page.body.nextCursor;
    } while (cursor);
    expect(ids).toEqual(['agent-b', 'agent-c', 'agent-a']);

    const first = await request(fixtureServer).get('/api/mesh/agents?limit=1');
    const asAgent = await request(fixtureServer)
      .get(`/api/mesh/agents?limit=1&cursor=${encodeURIComponent(first.body.nextCursor)}`)
      .set('X-DorkOS-Agent', 'not-a-real-token');
    expect(asAgent.status).toBe(400);
  });
});

/**
 * The `mesh_*` read tools answer each caller by the registry's own rule
 * (DOR-5300): an agent reading ANOTHER agent gets none of its private fields,
 * an agent reading itself (even through a symlinked folder) and the person get
 * every field, and a read that needs the tools' reach refuses when none is wired.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { AgentToolDeps } from '../../../core/agent-tool-kit/agent-tool-kit.js';
import type { PageCaller } from '../../../../lib/paging/caller-reader-key.js';
import { initBoundary } from '../../../../lib/boundary.js';
import { createMeshToolReach } from '../../../../startup/agent-tool-reach/mesh-tool-reach.js';
import {
  createMeshDiscoverHandler,
  createMeshInspectHandler,
  createMeshListHandler,
  createMeshQueryTopologyHandler,
  createMeshRegisterHandler,
  createMeshStatusHandler,
} from '../mesh-tools.js';

const PRIVATE = ['persona', 'conventions', 'permissions', 'mcpServers', 'workspace', 'projectPath'];

let root: string;
let scoutHome: string;
let scoutLink: string;
let SCOUT: Record<string, unknown> & { id: string };
let RANGER: Record<string, unknown> & { id: string };

beforeAll(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'mesh-reader-')));
  scoutHome = path.join(root, 'scout');
  scoutLink = path.join(root, 'scout-link');
  await mkdir(scoutHome);
  await symlink(scoutHome, scoutLink);
  // `mesh_discover` scans only inside the directory boundary.
  await initBoundary(root);
  const whole = (id: string, name: string) => ({
    id,
    name,
    runtime: 'claude-code',
    registeredAt: '2026-11-01T00:00:00.000Z',
    persona: `${name}’s instructions.`,
    conventions: { soul: true },
    permissions: { areas: { agents: 'allowed' } },
    mcpServers: [{ name: 'notes' }],
    workspace: { mode: 'home' },
    projectPath: path.join(root, name),
  });
  SCOUT = whole('agent-scout', 'scout');
  RANGER = whole('agent-ranger', 'ranger');
});

afterAll(() => rm(root, { recursive: true, force: true }));

/** Tool deps over a registry holding Scout and Ranger. */
function deps(wired = true): AgentToolDeps {
  const meshCore = {
    list: vi.fn(() => [SCOUT, RANGER]),
    listWithPaths: vi.fn(() =>
      [SCOUT, RANGER].map((a) => ({ id: a.id, name: a.name, projectPath: a.projectPath }))
    ),
    getSubject: vi.fn((id: string) => `relay.agent.ns.${id}`),
    getProjectPath: vi.fn(() => undefined),
    inspect: vi.fn((id: string) => ({
      agent: [SCOUT, RANGER].find((a) => a.id === id),
      health: {},
      relaySubject: null,
    })),
    getTopology: vi.fn(() => ({
      callerNamespace: '*',
      namespaces: [{ namespace: 'ns', agentCount: 2, agents: [SCOUT, RANGER] }],
      accessRules: [],
    })),
    getStatus: vi.fn(() => ({ totalAgents: 2, byProject: { [scoutHome]: 1 } })),
    registerByPath: vi.fn(async () => RANGER),
    discover: vi.fn(async function* () {
      for (const agent of [SCOUT, RANGER]) {
        yield { type: 'auto-import', data: { manifest: agent, path: agent.projectPath } };
      }
    }),
  };
  return {
    transcriptReader: {} as AgentToolDeps['transcriptReader'],
    defaultCwd: root,
    meshCore: meshCore as unknown as AgentToolDeps['meshCore'],
    ...(wired ? { meshReach: createMeshToolReach() } : {}),
  } as AgentToolDeps;
}

type Agent = Record<string, unknown>;
/** A tool result's structured answer. */
const answer = <T>(result: unknown) => (result as { structuredContent: T }).structuredContent;
/** Each read tool, as `caller` sees Scout and Ranger through it. */
const READS: Array<[string, (d: AgentToolDeps, caller: PageCaller) => Promise<Agent[]>]> = [
  [
    'mesh_list',
    async (d, caller) => {
      return answer<{ agents: Agent[] }>(await createMeshListHandler(d, () => caller)({})).agents;
    },
  ],
  [
    'mesh_inspect',
    async (d, caller) => {
      const inspect = createMeshInspectHandler(d, () => caller);
      const read = async (agentId: string) =>
        answer<{ agent: Agent }>(await inspect({ agentId })).agent;
      return [await read(SCOUT.id), await read(RANGER.id)];
    },
  ],
  [
    'mesh_query_topology',
    async (d, caller) => {
      const res = await createMeshQueryTopologyHandler(d, () => caller)({});
      return answer<{ namespaces: Array<{ agents: Agent[] }> }>(res).namespaces[0]!.agents;
    },
  ],
  [
    'mesh_discover',
    async (d, caller) => {
      const discover = createMeshDiscoverHandler(d, () => caller);
      const res = await discover({ roots: [root], includeRegistered: true });
      const text = (res as { content: Array<{ text: string }> }).content[0]!.text;
      const found = JSON.parse(text) as { registered: Array<{ manifest: Agent; path?: string }> };
      // The entry's folder rides beside the manifest: read it back as `projectPath`.
      return found.registered.map(({ manifest, path: home }) => ({
        ...manifest,
        ...(home === undefined ? {} : { projectPath: home }),
      }));
    },
  ],
];
const byId = (agents: Agent[], id: string) => agents.find((a) => a.id === id)!;

describe.each(READS)('%s', (_name, read) => {
  it('leaves out another agent’s private fields, and keeps the agent’s own', async () => {
    const agents = await read(deps(), { identity: { agentPath: scoutHome } });
    const ranger = byId(agents, RANGER.id);
    expect(ranger.name).toBe('ranger');
    for (const field of PRIVATE) expect(ranger).not.toHaveProperty(field);
    expect(byId(agents, SCOUT.id)).toMatchObject(SCOUT);
  });

  it('knows the agent itself when it names its folder through a symlink', async () => {
    const agents = await read(deps(), { identity: { agentPath: scoutLink } });
    expect(byId(agents, SCOUT.id)).toMatchObject(SCOUT);
    for (const field of PRIVATE) expect(byId(agents, RANGER.id)).not.toHaveProperty(field);
  });

  it('gives the person every field', async () => {
    const agents = await read(deps(), {});
    expect(byId(agents, RANGER.id)).toMatchObject(RANGER);
  });

  it('treats an agent token that resolves to nobody as another agent', async () => {
    const agents = await read(deps(), { agentIdentityPresented: true });
    for (const field of PRIVATE) expect(byId(agents, SCOUT.id)).not.toHaveProperty(field);
  });
});

describe('with nothing wired to reach', () => {
  const asScout = () => ({ identity: { agentPath: scoutHome } });
  const payloadOf = (result: unknown) =>
    JSON.parse((result as { content: Array<{ text: string }> }).content[0]!.text) as Record<
      string,
      unknown
    >;

  it.each([
    ['mesh_list', () => createMeshListHandler(deps(false), asScout)({})],
    ['mesh_inspect', () => createMeshInspectHandler(deps(false), asScout)({ agentId: RANGER.id })],
    [
      'mesh_discover',
      () =>
        createMeshDiscoverHandler(deps(false), asScout)({ roots: [root], includeRegistered: true }),
    ],
  ])('%s refuses, rather than answering without the reach', async (_name, call) => {
    const result = (await call()) as { isError?: boolean };
    expect(result.isError).toBe(true);
    expect(payloadOf(result)).toMatchObject({ code: 'MESH_UNWIRED' });
  });

  it('mesh_query_topology needs no reach, and still leaves another agent’s private fields out', async () => {
    const res = await createMeshQueryTopologyHandler(deps(false), asScout)({});
    const agents = answer<{ namespaces: Array<{ agents: Agent[] }> }>(res).namespaces[0]!.agents;
    for (const field of PRIVATE) expect(byId(agents, RANGER.id)).not.toHaveProperty(field);
  });
});

describe('mesh_status', () => {
  it('gives the count by folder to the person, and to an agent empty', async () => {
    const status = async (caller: PageCaller) =>
      answer<{ byProject: object }>(await createMeshStatusHandler(deps(), () => caller)())
        .byProject;
    expect(await status({})).toEqual({ [scoutHome]: 1 });
    expect(await status({ identity: { agentPath: scoutHome } })).toEqual({});
  });
});

describe('mesh_register', () => {
  it('answers an adopted agent’s file without its private fields to another agent', async () => {
    const register = async (caller: PageCaller) => {
      const res = await createMeshRegisterHandler(
        deps(),
        () => caller
      )({
        path: path.join(root, 'ranger'),
        name: 'ranger',
      });
      return JSON.parse((res as { content: Array<{ text: string }> }).content[0]!.text).agent;
    };
    const asScout = await register({ identity: { agentPath: scoutHome } });
    expect(asScout.id).toBe(RANGER.id);
    for (const field of PRIVATE) expect(asScout).not.toHaveProperty(field);
    expect(await register({})).toMatchObject(RANGER);
  });
});

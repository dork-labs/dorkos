/**
 * @vitest-environment node
 *
 * The writes no program's key may make, whatever its level: a mini app's settings for one
 * project, saving a folder to chat in, and starting a chat in one or with an agent. The real `/api` chain and `/mcp` route on an install
 * with an owner, and a real key: refused on the path, by id and over `/mcp`, with no card for the
 * person. Agents are refused on both doors too. The owner's own session, beside them, makes them all.
 */
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agents, sessionBirthAllocations, sessionLocations } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import { createTestDb } from '@dorkos/test-utils/db';
import { initBoundary } from '../../lib/boundary.js';
import { keyWriteAnswer } from '../../lib/program-reach/key-writes.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import type { AgentToolDeps } from '../../services/core/agent-tool-kit/agent-tool-kit.js';
import { ApprovalService } from '../../services/core/approvals/index.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import {
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../services/core/capabilities/tier-enforcement.js';
import { composeCapabilityRegistryForDocs } from '../../services/core/self-description/dorkos-registry.js';
import { createExternalMcpServer } from '../../services/core/mcp-server.js';
import { sessionLocationDomain } from '../../services/core/runtime-doors/session-locations/session-location-capability.js';
import {
  personChatOwnerKey,
  sessionLocationStore,
} from '../../services/core/runtime-seam/session-location-store.js';
import type { ExtensionManager } from '../../services/extensions/extension-manager.js';
import { extensionListDomain } from '../../services/extensions/http-capabilities/extension-list-capabilities.js';
import { personActivityActor } from '../../services/record/activity/activity-actor.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createMcpRoutes } from '../mcp.js';
import { toolCall } from './room-capabilities-unverified-agent.fixtures.js';
import { roomAuthorInstall } from './room-author-harness.js';

const install = roomAuthorInstall(() => []);

/** An agent tool a key may call, so `/mcp` serves tools and a missing one is told apart. */
const TOOL = {
  name: 'todo_promises',
  capabilities: [
    {
      ...composeCapabilityRegistryForDocs().get('todo_promises.update')!,
      invoke: async () => ({ ranTheTool: true }),
    },
  ],
};

const AGENT = '01JAKNXY392V20MYAZJ6Q5GD6T';
const FOLDER = '00000000-0000-4000-8000-000000000001';
const chatStarted = () => db.select().from(sessionBirthAllocations).all().length > 0;

let home: string;
let db: ReturnType<typeof createTestDb>;
let approvals: ApprovalService;

/** Each write: its path, and a body its path accepts. */
const WRITES = {
  'extensions.set_project_settings': () => ({
    method: 'put' as const,
    url: '/api/extensions/my-ext/project-settings',
    body: { project: home, value: { autonomy: 'always' } },
    named: { id: 'my-ext' },
    done: () => existsSync(path.join(home, 'extension-data', 'my-ext')),
    // Its bar answers a revoked agent, before the permission gate would.
    revoked: 'person_only',
    // Its person bar refuses every key, so it needs no row in `KEY_WRITES`.
    keyRow: undefined,
  }),
  'sessions.save_location': () => ({
    method: 'post' as const,
    url: '/api/session-locations',
    body: { cwd: home },
    named: {},
    done: () => db.select().from(sessionLocations).all().length > 0,
    revoked: 'forbidden',
    keyRow: 'person',
  }),
  'sessions.create_location_chat': () => {
    const ownerId = personChatOwnerKey(install.ownerId());
    db.insert(sessionLocations)
      .values({ id: FOLDER, ownerId, cwd: home, createdAt: '2026-10-06T00:00:00Z' })
      .run();
    return {
      method: 'post' as const,
      url: `/api/session-locations/${FOLDER}/chats`,
      body: {},
      named: { id: FOLDER },
      done: chatStarted,
      revoked: 'forbidden',
      keyRow: 'person',
    };
  },
  'sessions.create_agent_chat': () => {
    const at = '2026-10-06T00:00:00Z';
    db.insert(agents)
      .values({
        id: AGENT,
        name: 'made-up',
        runtime: 'claude-code',
        projectPath: home,
        registeredAt: at,
        updatedAt: at,
      })
      .run();
    const request = { kind: 'registered-agent', agentId: AGENT };
    return {
      method: 'post' as const,
      url: '/api/session-locations/chats',
      body: request,
      named: { request },
      done: chatStarted,
      revoked: 'forbidden',
      keyRow: 'person',
    };
  },
};
type WriteId = keyof typeof WRITES;
const IDS = Object.keys(WRITES) as WriteId[];

beforeEach(async () => {
  home = realpathSync(mkdtempSync(path.join(tmpdir(), 'person-only-key-writes-')));
  await initBoundary(home);
  db = createTestDb();
  approvals = new ApprovalService(createTestDb());
  initCapabilityTierGate({ approvals });
  const manager = {
    get: (id: string) =>
      id === 'my-ext'
        ? { id, manifest: { id, name: 'My Extension', version: '1.0.0' } }
        : undefined,
  } as unknown as ExtensionManager;
  const domains = [extensionListDomain, sessionLocationDomain];
  const registry = composeRegistry([...domains, TOOL], {
    logger: noopLogger,
    extensionPersonDeps: {
      manager,
      dorkHome: home,
      broadcastReloaded: () => {},
      personActor: personActivityActor,
      resolveProject: async () => ({ root: home, name: 'northwind' }),
      projectsOf: async () => [{ root: home, name: 'northwind' }],
    },
    sessionLocationDeps: {
      store: sessionLocationStore(db),
      agentPath: (id) => (id === AGENT ? home : undefined),
    },
  });
  install.serve([
    {
      path: '/mcp',
      routes: createMcpRoutes((caller) =>
        createExternalMcpServer(
          { defaultCwd: '/tmp/test', dorkHome: '/tmp/test-home' } as AgentToolDeps,
          undefined,
          registry,
          caller.identity,
          caller,
          caller.agentIdentityPresented
        )
      ),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: domains.flatMap((domain) => domain.capabilities),
      }),
    },
  ]);
});

afterEach(() => {
  installProgramReach(null);
  resetCapabilityTierGate();
  rmSync(home, { recursive: true, force: true });
});

/** Give the key this reach and level, and say whether it is the command line's saved key. */
function keyAt(
  level: keyof typeof PROGRAM_LEVELS,
  saved = false,
  reach: 'own' | 'all' = 'all'
): void {
  let keyId: string | undefined;
  installProgramReach({
    setting: (id) => {
      keyId = id;
      return { reach, level: PROGRAM_LEVELS[level], wordsTrusted: false };
    },
    seated: () => new Set(),
    savedKeyId: () => (saved ? keyId : undefined),
  });
}

const invoke = (id: WriteId) => `/api/capabilities/${id}/invoke`;

/** Call a tool over `/mcp` with the key. */
async function callTool(tool: string, input: Record<string, unknown>): Promise<string> {
  const req = install.as('program key', 'post', '/mcp');
  req.set('Accept', 'application/json, text/event-stream');
  return (await req.send(toolCall(tool, input))).text;
}

it('serves the key its agent tools over /mcp', async () => {
  keyAt('Full autonomy');
  const answer = await callTool('todo_promise_update', { id: 'promise-1', state: 'open' });
  expect(answer).toContain('ranTheTool');
});

describe.each(IDS)('%s', (id) => {
  it.each(['Ask first', 'Full autonomy'] as const)(
    'is refused to a key at %s on its path, by id and over /mcp, with no card',
    async (level) => {
      keyAt(level);
      const { method, url, body, named, done } = WRITES[id]();
      const byPath = await install.as('program key', method, url).send(body);
      expect([byPath.status, byPath.body.code]).toEqual([403, 'person_only']);
      const byId = await install.as('program key', 'post', invoke(id)).send({ ...named, ...body });
      expect([byId.status, byId.body.code]).toEqual([403, 'person_only']);
      // No such tool: neither write has an agent tool, under its own name or its id.
      for (const tool of [id, id.split('.')[1]!]) {
        expect(await callTool(tool, { ...named, ...body })).toContain(`Tool ${tool} not found`);
      }
      expect(done()).toBe(false);
      expect(approvals.listPending()).toEqual([]);
    }
  );

  it.each(['all', 'own'] as const)(
    'is refused on both doors to the command line’s saved key with login off and %s reach',
    async (reach) => {
      keyAt('Full autonomy', true, reach);
      const { method, url, body, named, done } = WRITES[id]();
      const byPath = await install.asProgramKeyLoginOff(method, url).send(body);
      expect([byPath.status, byPath.body.code]).toEqual([403, 'person_only']);
      const ask = install.asProgramKeyLoginOff('post', invoke(id));
      const byId = await ask.send({ ...named, ...body });
      expect([byId.status, byId.body.code]).toEqual([403, 'person_only']);
      expect(done()).toBe(false);
    }
  );

  it('is never left to a key’s level', () => {
    expect(keyWriteAnswer(id)).toBe(WRITES[id]().keyRow);
  });

  it('is refused on both doors to an agent, and to one whose access was turned off', async () => {
    const { method, url, body, named, done, revoked } = WRITES[id]();
    const doors = [
      [method, url, body],
      ['post', invoke(id), { ...named, ...body }],
    ] as const;
    for (const [verb, door, sent] of doors) {
      const agent = await install.as('verified agent', verb, door).send(sent);
      expect([agent.status, agent.body.code]).toEqual([403, 'person_only']);
      const off = await install.asRevokedAgent(verb, door).send(sent);
      expect([off.status, off.body.code]).toEqual([403, revoked]);
    }
    expect(done()).toBe(false);
    expect(approvals.listPending()).toEqual([]);
  });

  it('runs for the owner’s own session on both doors', async () => {
    const { method, url, body, named, done } = WRITES[id]();
    const byPath = await install.as('person, login on', method, url).send(body);
    expect([201, 204]).toContain(byPath.status);
    expect(done()).toBe(true);
    const byId = install.as('person, login on', 'post', invoke(id));
    expect((await byId.send({ ...named, ...body })).status).toBe(200);
  });
});

/** The yeses to a mini app's code have no row of their own: their person bar refuses every key. */
const YESES = [
  ['put', '/api/extensions/my-ext/run-approval', { version: '1.0.0', path: '/made-up/ext' }],
  [
    'post',
    '/api/capabilities/extensions.approve_run/invoke',
    { id: 'my-ext', version: '1.0.0', path: '/made-up/ext' },
  ],
  ['post', '/api/extensions/approve-set', {}],
  ['post', '/api/capabilities/extensions.approve_set/invoke', {}],
] as const;

it.each(YESES)('refuses a key a yes to a mini app’s code on %s %s', async (method, url, body) => {
  for (const reach of ['all', 'own'] as const) {
    keyAt('Full autonomy', true, reach);
    const saved = await install.asProgramKeyLoginOff(method, url).send(body);
    expect([saved.status, saved.body.code]).toEqual([403, 'person_only']);
  }
  keyAt('Full autonomy');
  const full = await install.as('program key', method, url).send(body);
  expect([full.status, full.body.code]).toEqual([403, 'person_only']);
  expect(approvals.listPending()).toEqual([]);
});

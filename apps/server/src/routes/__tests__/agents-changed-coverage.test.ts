/**
 * Every way an agent arrives, is renamed, or leaves — each one broadcasting
 * exactly once.
 *
 * ## Why this file exists rather than eight assertions spread around
 *
 * The whole argument for putting the observer at the `AgentRegistry` seam,
 * instead of on each route that mutates an agent, is that a seam cannot be
 * forgotten by the ninth caller. That is a claim about coverage, and a claim
 * about coverage is only worth what a test spends proving it. So this drives
 * each entry point through its REAL path — a real `MeshCore` over a real
 * database, real manifests on a real disk, the routes mounted as the server
 * mounts them — and counts the broadcasts.
 *
 * It drives the REAL wiring, `wireLiveChangeBroadcasts`, rather than
 * subscribing to `onAgentsChanged` directly — which would prove the seam and
 * not the wire, the same gap `unregister-cascade.integration.test.ts` was
 * written to close for `onUnregister`. The payload decisions that wiring makes
 * are probed next door in `services/core/streams/__tests__/live-change-broadcasts.test.ts`;
 * this file is about which WRITES reach it. That `index.ts` really calls it is
 * held by `services/core/__tests__/event-union-census.test.ts`, which scans the
 * server tree for the literal names and fails if the event union lists one
 * nothing broadcasts.
 *
 * **Run it with a fresh `@dorkos/mesh` build.** `pnpm test` gets one from
 * turbo's `^build`, but the targeted `pnpm vitest run <path>` loop does not, and
 * `apps/server/vitest.config.ts` does not alias this package — by that file's
 * own rule, which scopes aliases to modules whose SOURCE TEXT is the subject of
 * a test, and mesh here is a dependency being exercised rather than read. So a
 * stale dist can hand this file yesterday's observer and pass. If you are
 * changing `packages/mesh` and running this alone:
 * `pnpm --filter @dorkos/mesh build` first.
 *
 * ## The number that matters is ONE
 *
 * Not "at least one": a write that broadcasts twice makes every open window
 * refetch twice, and a five-minute reconciler pass that broadcast once per agent
 * it re-observed would be a polling loop wearing an event's name. Each case
 * asserts the exact count.
 *
 * @vitest-environment node
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { meshDoorPorts } from './mesh/mesh-read-views.js';

// Passthrough boundary validation. Every entry point below validates the paths
// it is handed, and the temp directories these cases use are outside whatever
// boundary the ambient environment resolves.
vi.mock('../../lib/boundary.js', () => ({
  validateBoundary: vi.fn(async (p: string) => p),
  validateBoundaryOrDorkHome: vi.fn(async (p: string) => p),
  resolveAgentsRoot: vi.fn(async () => '/mock-data/agents'),
  resolveCanonicalPath: vi.fn(async (p: string) => (p === '~' ? '/mock-home' : p)),
  expandTilde: (p: string) => p,
  getBoundary: vi.fn(() => '/mock/home'),
  initBoundary: vi.fn().mockResolvedValue('/mock/home'),
  isWithinBoundary: vi.fn().mockResolvedValue(true),
  BoundaryError: class BoundaryError extends Error {
    code: string;
    constructor(message: string, code: string) {
      super(message);
      this.name = 'BoundaryError';
      this.code = code;
    }
  },
}));

// The unregister route scans the filesystem for orphaned marketplace installs
// before it removes anything. Not what this file is about, and it is slow.
vi.mock('../../services/mesh/orphaned-installs.js', () => ({
  logOrphanedInstalls: vi.fn().mockResolvedValue(undefined),
}));

import { MeshCore } from '@dorkos/mesh';
import { RelayCore } from '@dorkos/relay';
import { createTestDb } from '@dorkos/test-utils/db';
import type { Db } from '@dorkos/db';
import { readManifest, writeManifest } from '@dorkos/shared/manifest';
import { AGENT_MANIFEST_PATH, UNINSTALLED_AGENT_PATH } from '@dorkos/marketplace';
import type { RequestListener } from 'node:http';
import { createMeshRoutes } from '../mesh.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { meshDomain } from '../../services/mesh/doors/mesh-capabilities.js';
import { createAgentsRoutes } from '../agents.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';

// The `/api` chain reads config (login, the host allowlist); nothing is set.
vi.mock('../../services/core/config-manager.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/core/config-manager.js')>()),
  configManager: { get: vi.fn().mockReturnValue(null), set: vi.fn() },
}));
import { eventFanOut } from '../../services/core/event-fan-out.js';
import { setOnAgentCreated } from '../../services/core/agent-created-hook.js';
import { wireLiveChangeBroadcasts } from '../../services/core/streams/screen/live-change-broadcasts.js';
import { createMeshRegisterHandler } from '../../services/mesh/agent-tools/mesh-tools.js';
import { createMeshToolReach } from '../../startup/agent-tool-reach/mesh-tool-reach.js';
import { createMeshAgentRegistry } from '../../services/marketplace/flows/mesh-agent-registry.js';
import type { AgentToolDeps } from '../../services/core/agent-tool-kit/agent-tool-kit.js';
import {
  clearTestHomes,
  registerEveryFolderAsHome,
} from '../../services/core/agent-identity/__tests__/agent-home-fixture.js';

// Every scratch folder counts as a registered home here, so this suite's
// mocked mesh decides who is an agent, as it did before homes (DOR-2355).
beforeEach(() => registerEveryFolderAsHome());
afterEach(() => clearTestHomes());

/** One bound listener for the file; the app behind it is swapped per case. */
const fixtureTarget = swappableServer();
const fixtureServer = fixtureTarget.server;

const tempDirs: string[] = [];

/** A temp directory removed after the case that made it. */
async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

let db: Db;
let relay: RelayCore;
let mesh: MeshCore;
let app: RequestListener;
let base: string;
let agentsHome: string;
/** Every `agents_changed` payload the fan-out carried during a case. */
let broadcasts: Array<Record<string, unknown>>;
let unsubscribe: () => void;

beforeEach(async () => {
  db = createTestDb();
  relay = new RelayCore({ dataDir: await makeTempDir('agents-changed-relay-') });
  base = await makeTempDir('agents-changed-base-');
  agentsHome = await makeTempDir('agents-changed-home-');
  mesh = new MeshCore({ db, relayCore: relay, defaultScanRoot: base, agentsHomeDir: agentsHome });

  broadcasts = [];
  unsubscribe = eventFanOut.subscribe((eventName, data) => {
    if (eventName === 'agents_changed') broadcasts.push(data as Record<string, unknown>);
  });

  // The REAL wiring, the same call `index.ts` makes. No config manager or
  // connection store is needed here — this file is about agent writes — so
  // each gets an inert one.
  wireLiveChangeBroadcasts({
    meshCore: mesh,
    configManager: { onChange: () => () => {} },
    communityConnections: { onChange: () => () => {} },
    eventFanOut,
  });

  // The agent-created seam is module-level and set by index.ts; nothing here
  // needs it, and leaving another suite's listener attached would run it.
  setOnAgentCreated(null);

  app = honoGroupListener([
    capabilityGroup(meshDomain, { meshDeps: { meshCore: mesh, ...meshDoorPorts } }),
    { path: '/api/mesh', routes: createMeshRoutes({ meshCore: mesh }) },
    { path: '/api/agents', routes: createAgentsRoutes({ meshCore: mesh }) },
  ]);
  fixtureTarget.mount(app);
});

afterEach(async () => {
  unsubscribe();
  setOnAgentCreated(null);
  mesh?.close();
  await relay.close();
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
  vi.clearAllMocks();
});

/** A project directory under the scan root, with no manifest of its own yet. */
async function makeProjectDir(name: string): Promise<string> {
  const dir = path.join(base, 'proj', name);
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

/** Register an agent and clear the broadcast it made, so a case starts clean. */
async function registerAndReset(name: string): Promise<{ id: string; dir: string }> {
  const dir = await makeProjectDir(name);
  const manifest = await mesh.registerByPath(dir, { name, runtime: 'claude-code' });
  broadcasts = [];
  return { id: manifest.id, dir };
}

describe('every agent mutation entry point broadcasts agents_changed exactly once', () => {
  it('POST /api/mesh/agents', async () => {
    const dir = await makeProjectDir('http-register');

    const res = await request(fixtureServer)
      .post('/api/mesh/agents')
      .send({ path: dir, overrides: { name: 'http-register', runtime: 'claude-code' } });

    expect(res.status).toBe(201);
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0]).toMatchObject({
      kind: 'registered',
      agentId: res.body.id,
      name: 'http-register',
    });
    expect(typeof broadcasts[0].changedAt).toBe('string');
  });

  it('PATCH /api/mesh/agents/:id', async () => {
    const { id } = await registerAndReset('http-patch');

    const res = await request(fixtureServer)
      .patch(`/api/mesh/agents/${id}`)
      .send({ displayName: 'Renamed By The Operator' });

    expect(res.status).toBe(200);
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0]).toMatchObject({
      kind: 'updated',
      agentId: id,
      displayName: 'Renamed By The Operator',
    });
  });

  it('DELETE /api/mesh/agents/:id', async () => {
    const { id } = await registerAndReset('http-delete');

    const res = await request(fixtureServer).delete(`/api/mesh/agents/${id}`);

    expect(res.status).toBe(200);
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0]).toMatchObject({ kind: 'removed', agentId: id, name: 'http-delete' });
    // The row really is gone, so the event is not describing a write that did
    // not happen.
    expect(mesh.get(id)).toBeUndefined();
  });

  it('POST /api/agents — the create pipeline', async () => {
    const dir = await makeProjectDir('agents-post');

    const res = await request(fixtureServer)
      .post('/api/agents')
      .send({ directory: dir, name: 'agents-post', runtime: 'claude-code' });

    expect(res.status).toBe(201);
    // The pipeline writes the manifest itself and then syncs the DB cache
    // (ADR-0043), so the one broadcast comes from the sync, not the route.
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0]).toMatchObject({ kind: 'registered', agentId: res.body.id });
  });

  it('PATCH /api/agents/current — an agent editing ITSELF through agent-updater', async () => {
    const { id, dir } = await registerAndReset('self-edit');

    const res = await request(fixtureServer)
      .patch('/api/agents/current')
      .query({ path: dir })
      .send({ displayName: 'What I Call Myself' });

    expect(res.status).toBe(200);
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0]).toMatchObject({
      kind: 'updated',
      agentId: id,
      displayName: 'What I Call Myself',
    });
  });

  it('MeshCore.syncFromDisk — a manifest edited outside DorkOS', async () => {
    const { id, dir } = await registerAndReset('sync-from-disk');
    const manifest = await readManifest(dir);
    await writeManifest(dir, { ...manifest!, description: 'edited by hand' });

    expect(await mesh.syncFromDisk(dir)).toBe('synced');

    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0]).toMatchObject({ kind: 'updated', agentId: id });
  });

  it('the reconciler adopting a manifest it found on disk', async () => {
    // A `.dork/agent.json` appears in the managed agents home — a marketplace
    // install, a `git clone`, a person copying a folder — and nothing told
    // DorkOS. The five-minute pass is what finds it, and until now that
    // adoption was invisible until someone reloaded the page.
    const adopted = path.join(agentsHome, 'adopted');
    await fs.mkdir(adopted, { recursive: true });
    await writeManifest(adopted, {
      id: '01JKAD0PTED000000000000000',
      name: 'adopted',
      description: '',
      runtime: 'claude-code',
      capabilities: [],
      behavior: { responseMode: 'always' },
      registeredAt: new Date().toISOString(),
      registeredBy: 'user',
      personaEnabled: true,
      mcpServers: [],
      workspace: { mode: 'home' },
    });

    mesh.startPeriodicReconciliation(20);

    await vi.waitFor(() => expect(broadcasts).toHaveLength(1), { timeout: 5_000 });
    expect(broadcasts[0]).toMatchObject({
      kind: 'registered',
      agentId: '01JKAD0PTED000000000000000',
      name: 'adopted',
    });

    // …and the passes after it say NOTHING, because re-seeing a known agent is
    // not news. This is the property that keeps `agents_changed` from becoming a
    // timer: the scanner re-yields every manifest-bearing directory it walks
    // past, on every pass.
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(broadcasts).toHaveLength(1);
  });

  it('a marketplace agent uninstall — the registry surface index.ts hands UninstallFlow', async () => {
    const { id, dir } = await registerAndReset('uninstalled-package');
    // `UninstallSideEffects.removeAgent` parks the manifest BEFORE it unregisters, so
    // no live agent.json is left for a scan to adopt again. Do the same here, so
    // the case proves the removal still reaches the wire with the manifest gone.
    await fs.rename(
      path.join(dir, ...AGENT_MANIFEST_PATH.split('/')),
      path.join(dir, ...UNINSTALLED_AGENT_PATH.split('/'))
    );

    const removed = await createMeshAgentRegistry(() => mesh).unregisterAtPath(dir);

    expect(removed).toEqual({ id, directoryDenied: false });
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0]).toMatchObject({
      kind: 'removed',
      agentId: id,
      name: 'uninstalled-package',
    });
    // Gone now, not after the reconciler's grace sweep (DOR-2066).
    expect(mesh.get(id)).toBeUndefined();
    expect(mesh.getByPath(dir)).toBeUndefined();
  });

  it('the in-session mesh_register MCP tool', async () => {
    const dir = await makeProjectDir('mcp-register');
    const meshRegister = createMeshRegisterHandler({
      meshCore: mesh,
      meshReach: createMeshToolReach(),
    } as unknown as AgentToolDeps);

    const result = await meshRegister({ path: dir, name: 'mcp-register', runtime: 'claude-code' });

    expect(result.isError).toBeFalsy();
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0]).toMatchObject({ kind: 'registered', name: 'mcp-register' });
  });
});

describe('what must NOT reach the wire', () => {
  it('a heartbeat says nothing — it happens on every message an agent sends', async () => {
    const { id, dir } = await registerAndReset('heartbeat');

    await request(fixtureServer).post(`/api/mesh/agents/${id}/heartbeat`).send({});
    mesh.updateLastSeen(id, 'message_sent');

    expect(broadcasts).toEqual([]);
    // Two controls, because silence proves nothing on its own. First: the
    // health write really landed, so this is the contract and not a no-op
    // passing for one. Second: this fixture CAN still speak — an identity write
    // on the same agent, right after, is heard. Without the second, a broken
    // subscription would pass this case.
    expect(mesh.agentRegistry.getWithHealth(id)!.lastSeenEvent).toBe('message_sent');
    await request(fixtureServer)
      .patch('/api/agents/current')
      .query({ path: dir })
      .send({ displayName: 'Still Listening' });
    expect(broadcasts).toHaveLength(1);
  });

  it('the payload carries names and ids — not the manifest body, not the path', async () => {
    const dir = await makeProjectDir('payload-shape');
    await request(fixtureServer)
      .post('/api/mesh/agents')
      .send({
        path: dir,
        overrides: {
          name: 'payload-shape',
          runtime: 'claude-code',
          description: 'a description nobody on the stream should receive',
          capabilities: ['code-review'],
        },
      });

    expect(broadcasts).toHaveLength(1);
    expect(Object.keys(broadcasts[0]).sort()).toEqual([
      'agentId',
      'changedAt',
      'displayName',
      'kind',
      'name',
    ]);
    expect(JSON.stringify(broadcasts[0])).not.toContain('a description nobody');
    expect(JSON.stringify(broadcasts[0])).not.toContain('code-review');
    // The directory is on the IN-PROCESS event and off the wire: this frame is
    // global, an agent's connection receives it, and nothing on the client
    // reads the payload at all.
    expect(JSON.stringify(broadcasts[0])).not.toContain(dir);
    expect(mesh.getProjectPath((broadcasts[0] as { agentId: string }).agentId)).toBe(dir);
  });
});

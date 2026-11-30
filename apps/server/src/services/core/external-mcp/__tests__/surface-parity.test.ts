/**
 * Drift guard: the two MCP servers must describe every shared tool identically
 * (DOR-499).
 *
 * DorkOS puts the same tools on two servers — the in-session `dorkos` server and
 * the external `/mcp` server. Their names, descriptions, and input schemas used to
 * be typed out twice, and drifted: seven tools ended up with two different
 * descriptions, and `mesh_discover` with two different input schemas (the external
 * copy omitted `includeRegistered`, a field the shared handler reads, so no
 * external caller could reach that branch).
 *
 * They now come from one declaration per tool: every DorkOS tool is a capability (C9b), which
 * the registry projects onto both servers, so drift has no place left to happen. What this file
 * still pins is which tools each server lists.
 *
 * It reads the LIVE servers rather than the definition tables, so it cannot be
 * satisfied by a table that agrees with itself.
 *
 * @vitest-environment node
 */
import { createTaskToolReach } from '../../../../startup/agent-tool-reach/task-tool-reach.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import request, { type Response } from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
vi.mock('@dorkos/shared/manifest', () => ({ readManifest: vi.fn().mockResolvedValue(null) }));

import { createExternalMcpServer } from '../../mcp-server.js';
import { createApiApp } from '../../../../http/api-chain.js';
import { frontDoorListener } from '../../../../http/front-door.js';
import { createMcpRoutes } from '../../../../routes/mcp.js';
import { MainRequestAdmission } from '../../lifecycle/main-request-admission.js';
import { initConfigManager } from '../../config-manager.js';
import { rotateMcpLocalToken } from '../../auth/mcp-local-token.js';
import { uiDomain } from '../../../session/browser-seat/ui-capabilities.js';
import type { AgentToolDeps } from '../../agent-tool-kit/agent-tool-kit.js';
import type { MarketplaceMcpDeps } from '../../../marketplace-mcp/marketplace-mcp-tools.js';

/**
 * Deps with every optional service present.
 *
 * The in-session domain getters return `[]` when their service is missing, so a
 * minimal fixture would silently compare a fraction of the surface and pass. Only
 * registration is exercised here, never a handler, so opaque stubs are enough.
 */
function createFullDeps(): AgentToolDeps {
  const stub = {} as never;
  return {
    transcriptReader: {
      listSessions: vi.fn().mockResolvedValue([]),
    } as unknown as AgentToolDeps['transcriptReader'],
    defaultCwd: '/tmp/test',
    dorkHome: '/tmp/dorkos-test-home',
    taskStore: stub,
    tasksReach: createTaskToolReach(),
    relayCore: stub,
    adapterManager: stub,
    traceStore: stub,
    bindingStore: stub,
    bindingRouter: stub,
    meshCore: stub,
    extensionManager: stub,
    runtimeRegistry: stub,
    activityService: stub,
  };
}

function createMarketplaceDeps(): MarketplaceMcpDeps {
  return {
    dorkHome: '/tmp/test',
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  } as unknown as MarketplaceMcpDeps;
}

interface ToolListEntry {
  name: string;
  description?: string;
  inputSchema?: { properties?: Record<string, unknown> };
}

interface JsonRpcMessage {
  result?: { tools?: ToolListEntry[] };
}

const requestTarget = swappableServer();

function parseResponse(res: Response): JsonRpcMessage {
  const contentType = (res.headers['content-type'] as string) ?? '';
  if (contentType.includes('text/event-stream')) {
    for (const line of res.text.split('\n')) {
      if (line.startsWith('data: ')) return JSON.parse(line.slice(6)) as JsonRpcMessage;
    }
  }
  return res.body as JsonRpcMessage;
}

let dorkHome: string;
let localToken: string;

// The production `/mcp` mount: the `/api` chain, then the endpoint's own gates
// (origin, on/off switch, credential, rate limit) in front of the server.
beforeAll(() => {
  dorkHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-surface-parity-'));
  initConfigManager(dorkHome);
  localToken = rotateMcpLocalToken(dorkHome);
  const app = createApiApp({ admission: new MainRequestAdmission() });
  app.route(
    '/mcp',
    createMcpRoutes(() => createExternalMcpServer(createFullDeps(), createMarketplaceDeps()))
  );
  requestTarget.mount(frontDoorListener(app));
});

afterAll(() => {
  fs.rmSync(dorkHome, { recursive: true, force: true });
});

/** Every tool the live external `/mcp` server advertises. */
async function fetchExternalTools(): Promise<ToolListEntry[]> {
  const res = await request(requestTarget.server)
    .post('/mcp')
    .set('Authorization', `Bearer ${localToken}`)
    .set('Content-Type', 'application/json')
    .set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', method: 'tools/list', id: 1 });
  expect(res.status).toBe(200);
  return parseResponse(res).result?.tools ?? [];
}

describe('in-session and external MCP surface parity', () => {
  it('keeps browser and UI control verbs session-only, with the two declared document operations external', async () => {
    // Document send/state operations expose their explicit external surface;
    // browser driving and UI control remain confined to the owning session.
    const external = new Set((await fetchExternalTools()).map((tool) => tool.name));
    const uiTools = uiDomain.capabilities.map((c) => c.surfaces.mcp!.toolName);

    expect(uiTools.length).toBeGreaterThan(10);
    expect(uiTools.filter((name) => external.has(name)).sort()).toEqual([
      'canvas_patch_state',
      'canvas_send',
    ]);
  });
});

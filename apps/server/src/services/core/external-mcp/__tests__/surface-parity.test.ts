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
 * They now come from one definition per tool, projected onto the external server by
 * `register-from-definitions.ts`. That makes drift structurally impossible for
 * anything registered that way — which is exactly why this test is here: it fails
 * the moment someone goes back to hand-writing a description or a schema at a
 * registration site, which is the only way the old bug can return.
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
import { handRegisteredInSessionTools } from '../../../runtimes/claude-code/mcp-tools/index.js';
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
  it('describes every shared tool identically on both servers', async () => {
    const external = await fetchExternalTools();
    const inSession = handRegisteredInSessionTools(createFullDeps());

    const externalByName = new Map(external.map((tool) => [tool.name, tool]));
    const shared = inSession.filter((tool) => externalByName.has(tool.name));
    // A fixture that stopped building one of the two servers would otherwise pass
    // by comparing nothing at all. The floor falls as groups become capabilities (C9a,
    // C9b), which the registry projects onto both servers from one declaration.
    // No hand tool is left (C9b): both servers project every tool from one declaration.
    expect(shared).toEqual([]);

    const mismatches: string[] = [];
    for (const tool of shared) {
      const externalTool = externalByName.get(tool.name);
      if (externalTool?.description !== tool.description) {
        mismatches.push(
          `${tool.name}: description differs\n  external:   ${externalTool?.description}\n  in-session: ${tool.description}`
        );
      }
      const externalKeys = Object.keys(externalTool?.inputSchema?.properties ?? {}).sort();
      const inSessionKeys = Object.keys(tool.inputSchema ?? {}).sort();
      if (externalKeys.join(',') !== inSessionKeys.join(',')) {
        mismatches.push(
          `${tool.name}: input schema differs\n  external:   ${externalKeys.join(', ')}\n  in-session: ${inSessionKeys.join(', ')}`
        );
      }
    }

    expect(
      mismatches,
      'these tools are described differently on the two servers, so one of them was hand-written instead of projected from the shared definition'
    ).toEqual([]);
  });

  it('keeps the in-session-only tools off the external server', async () => {
    // No hand tool is in-session-only any more, and nothing external-only exists.
    // Pinned so neither half of that changes by accident. The last two,
    // `relay_notify_user` and `binding_list_sessions`, are capabilities declaring
    // `servers: ['in-session']` (C9b), pinned in `relay/agent-tools/__tests__/relay-message-d4.test.ts`.
    //
    // It used to be fifteen. Thirteen of them — `control_ui`, `get_ui_state` and
    // every `browser_*` verb — are `ui` CAPABILITIES now (spec
    // `canvas-agent-seat` §5), so they are not hand-registered at all and this
    // list cannot speak for them. The property they were on this list for is
    // unchanged and is asserted where it now lives: the `ui` domain declares
    // `servers: ['in-session']` and nothing else, pinned by
    // `session/browser-seat/__tests__/ui-capabilities.test.ts`.
    const external = new Set((await fetchExternalTools()).map((tool) => tool.name));
    const inSession = handRegisteredInSessionTools(createFullDeps()).map((tool) => tool.name);

    expect([...inSession].filter((name) => !external.has(name)).sort()).toEqual([]);
  });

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

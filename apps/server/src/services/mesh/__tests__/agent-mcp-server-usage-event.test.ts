/**
 * The anonymous `mcp_server_added` usage event (DOR-5002): `local` for a
 * server added to one agent, `project` for one imported from the agent's
 * `.mcp.json`, and nothing for an add the service refuses. Same real-manifest
 * setup as `agent-mcp-server-service.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// Computer-side code reads agent facts through the port, wired as boot does.
import '../../core/agent-identity/__tests__/wire-test-facts.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { writeManifest } from '@dorkos/shared/manifest';
import type { AgentManifest, McpServerTransport } from '@dorkos/shared/mesh-schemas';
import type { TelemetryEventInput } from '@dorkos/shared/telemetry-events';
import { AgentMcpServerService } from '../agent-mcp-server-service.js';
import { setProductEventSink } from '../../../lib/telemetry-events/product-events.js';

const AGENT_ID = '01HV7KJZZZ0000000000000000';

const manifest: AgentManifest = {
  workspace: { mode: 'home' },
  id: AGENT_ID,
  name: 'test-agent',
  description: 'A test agent',
  runtime: 'claude-code',
  capabilities: [],
  behavior: { responseMode: 'always' },
  registeredAt: '2026-08-03T00:00:00.000Z',
  registeredBy: 'test-suite',
  personaEnabled: true,
  isSystem: false,
  mcpServers: [],
};

const stdioConn: McpServerTransport = {
  transport: 'stdio',
  command: 'node',
  args: ['server.js'],
  env: {},
};

describe('mcp_server_added usage event', () => {
  let projectPath: string;
  let service: AgentMcpServerService;
  let events: TelemetryEventInput[];

  beforeEach(async () => {
    projectPath = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-mcp-usage-'));
    await writeManifest(projectPath, manifest);
    service = new AgentMcpServerService({
      agents: { get: (id) => (id === AGENT_ID ? { projectPath } : undefined) },
      logger: { warn: () => {} },
    });
    events = [];
    setProductEventSink((e) => events.push(e));
  });

  afterEach(async () => {
    setProductEventSink(null);
    await fs.rm(projectPath, { recursive: true, force: true });
  });

  it('reports a server added to one agent as local', async () => {
    await service.add({ agentId: AGENT_ID, name: 'notes', connection: stdioConn, addedBy: 'ana' });
    expect(events).toEqual([{ event: 'mcp_server_added', properties: { scope: 'local' } }]);
  });

  it('reports a server imported from the project as project', async () => {
    await fs.writeFile(
      path.join(projectPath, '.mcp.json'),
      JSON.stringify({ mcpServers: { filesystem: { command: 'npx', args: ['-y', '@mcp/fs'] } } }),
      'utf-8'
    );
    await service.import({ agentId: AGENT_ID, name: 'filesystem', addedBy: 'ana' });
    expect(events).toEqual([{ event: 'mcp_server_added', properties: { scope: 'project' } }]);
  });

  it('sends nothing for an add it refuses', async () => {
    await service.add({ agentId: AGENT_ID, name: 'notes', connection: stdioConn, addedBy: 'ana' });
    events.length = 0;

    await expect(
      service.add({ agentId: AGENT_ID, name: 'notes', connection: stdioConn, addedBy: 'ana' })
    ).rejects.toMatchObject({ code: 'DUPLICATE_NAME' });
    expect(events).toEqual([]);
  });
});

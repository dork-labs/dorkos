import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { noopLogger } from '@dorkos/shared/logger';
import { createMockSessionWithReading, FakeAgentRuntime } from '@dorkos/test-utils';
import { expect, it, vi } from 'vitest';
import { ActivityService } from '../../../services/record/activity/activity-service.js';
import { ApprovalService } from '../../../services/core/approvals/index.js';
import { initConfigManager } from '../../../services/core/config-manager.js';
import { RuntimeRegistry } from '../../../services/core/runtime-registry.js';
import { composeDorkOsCapabilityRegistry } from '../../../services/core/self-description/dorkos-registry.js';
import {
  agentLookupFor,
  createRoomHarness,
} from '../../../services/rooms/__tests__/room-test-harness.js';
import { TestModeRuntime } from '../../../services/runtimes/test-mode/test-mode-runtime.js';
import { startCardLevel } from '../../../services/runtimes/start-card.js';
import { createServerRefs } from '../../server-refs.js';
import { keyWritesOf } from '../../../lib/program-reach/key-writes.js';
import { wireMcpToolSurfaces } from '../mcp-tool-surfaces.js';

function readToolResult(result: unknown): unknown {
  const { content, isError } = CallToolResultSchema.parse(result);
  expect(isError).not.toBe(true);
  const [item] = content;
  if (content.length !== 1 || item?.type !== 'text') {
    throw new Error('Expected one text item from the tool');
  }
  return JSON.parse(item.text);
}

it('serves operator tools through the boot MCP factory without a Claude Code runtime', async () => {
  const dorkHome = await mkdtemp(join(tmpdir(), 'dorkos-mcp-tools-'));
  try {
    initConfigManager(dorkHome);
    const cwd = join(dorkHome, 'project');
    const runtimes = new RuntimeRegistry();
    const runtime = new TestModeRuntime();
    runtime.ensureSession('fixture-chat', { cwd, permissionMode: 'always-allow' });
    runtime.ensureSession('other-chat', {
      cwd: join(dorkHome, 'other-project'),
      permissionMode: 'always-allow',
    });
    runtimes.register(runtime);
    runtimes.setDefault(runtime.type);

    const { db, bridges, service } = createRoomHarness({ agents: agentLookupFor({}) });
    const refs = createServerRefs();
    expect(refs.claudeRuntime).toBeNull();
    expect(runtimes.listRuntimes().map(({ type }) => type)).toEqual(['test-mode']);
    const factory = wireMcpToolSurfaces(
      refs,
      {
        dorkHome,
        activityService: new ActivityService(db),
        approvalService: new ApprovalService(db),
        roomBridges: bridges,
        notifyDm: undefined,
        roomService: service,
      },
      runtimes
    );
    if (!refs.mcpToolDeps) throw new Error('Boot did not compose the operator tools');
    const registry = composeDorkOsCapabilityRegistry({
      logger: noopLogger,
      operatorDeps: refs.mcpToolDeps,
    });
    refs.capabilityRegistry = registry;

    // Boot hands Claude Code's own card the level a start will run at, over the same tools.
    const level = vi.spyOn(refs.mcpToolDeps.coreReach!, 'limitedStartMode');
    level.mockResolvedValue('acceptEdits');
    const facts = { chosenFull: false, ceilinged: true, runtime: 'claude-code', neverAsks: false };
    const caller = {
      identity: { agentPath: cwd, displayName: 'Ana', createdAt: '2026-12-01T00:00:00.000Z' },
      sessionId: 'fixture-chat',
      sessionTurnFacts: { ...facts, runningMode: 'default' },
    };
    expect(await startCardLevel({ prompt: 'x', cwd }, caller)).toBe('acceptEdits');
    expect(level).toHaveBeenCalledWith(
      refs.mcpToolDeps,
      { prompt: 'x', cwd },
      expect.objectContaining({
        agentPath: cwd,
        sessionId: 'fixture-chat',
        permissionMode: 'default',
      })
    );

    // The boot factory hands a key's level on to the tools: this one is Read only.
    const keyWrites = keyWritesOf({ user: { credential: 'api-key', credentialId: 'key-1' } })!;
    const keyServer = await factory({ keyWrites });
    const keyClient = new Client({ name: 'boot-key-test', version: '1.0.0' });
    const [keySide, keyServerSide] = InMemoryTransport.createLinkedPair();
    try {
      await Promise.all([keyServer.connect(keyServerSide), keyClient.connect(keySide)]);
      const change = {
        name: 'update_agent',
        arguments: { agent_id: 'agent-1', displayName: 'Ana' },
      };
      expect(JSON.stringify(await keyClient.callTool(change))).toContain('key_read_only');
    } finally {
      await keyClient.close();
      await keyServer.close();
    }

    const server = await factory({});
    const client = new Client({ name: 'boot-tools-test', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
      const { tools } = await client.listTools();
      // D9 (C11): every former hand tool whose service runs here is on `/mcp` with no Claude
      // Code runtime, beside the catalog itself; none of them is Claude Code's to build.
      expect(tools.map(({ name }) => name)).toEqual(
        expect.arrayContaining([
          'ping',
          'get_server_info',
          'get_session_count',
          'get_agent',
          'accounts_usage',
          'accounts_probe',
          'session_start',
          'create_agent',
          'list_capabilities',
        ])
      );
      const ping = await client.callTool({ name: 'ping', arguments: {} });
      expect(readToolResult(ping)).toMatchObject({ status: 'pong', server: 'dorkos' });
      // The operator capabilities answer through the boot registry itself, not only on `/mcp`.
      await expect(registry.invoke('operator.ping_server', {}, {})).resolves.toMatchObject({
        status: 'pong',
        server: 'dorkos',
      });
      const listed = readToolResult(
        await client.callTool({ name: 'list_capabilities', arguments: { domain: 'operator' } })
      ) as { capabilities: { id: string }[] };
      expect(listed.capabilities.map(({ id }) => id)).toEqual(
        expect.arrayContaining(['operator.ping_server', 'operator.get_server_info'])
      );
      const count = async () =>
        readToolResult(await client.callTool({ name: 'get_session_count', arguments: { cwd } }));
      const healthy = { runtime: runtime.type, count: 1, complete: true };
      expect(await count()).toEqual({
        count: 1,
        backgroundWork: 0,
        cwd,
        complete: true,
        runtimes: [healthy],
        warnings: [],
      });

      // A runtime registered after boot can lose some accounts but still report real chats.
      const partial = new FakeAgentRuntime('partial');
      partial.listSessionsWithWarnings.mockResolvedValue({
        sessions: ['retired', 'current'].map((id) =>
          createMockSessionWithReading({ id, runtime: partial.type })
        ),
        warnings: ['fixture-a', 'fixture-b'].map((account) => ({
          runtime: partial.type,
          message: 'Fixture listing details',
          account,
        })),
      });
      partial.getInternalSessionId.mockReturnValue('current');
      runtimes.register(partial);
      const unavailable = new FakeAgentRuntime('unavailable');
      unavailable.listSessions.mockRejectedValue(new Error('Fixture listing failure'));
      runtimes.register(unavailable);
      expect(await count()).toEqual({
        count: 2,
        backgroundWork: 0,
        cwd,
        complete: false,
        runtimes: [
          healthy,
          { runtime: partial.type, count: 1, complete: false },
          { runtime: unavailable.type, count: 0, complete: false },
        ],
        warnings: [
          { runtime: partial.type, message: 'Some chats could not be counted.' },
          { runtime: unavailable.type, message: 'Some chats could not be counted.' },
        ],
      });
      expect(partial.listSessionsWithWarnings).toHaveBeenCalledWith(cwd);
    } finally {
      await client.close();
      await server.close();
    }
  } finally {
    await rm(dorkHome, { recursive: true, force: true });
  }
});

import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { MeshCore } from '@dorkos/mesh';
import { noopLogger } from '@dorkos/shared/logger';
import { createTestDb } from '@dorkos/test-utils/db';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { expect, it, vi } from 'vitest';
import { initBoundary } from '../../../../lib/boundary.js';
import { registerClaudeCodeFacts } from '../../../../startup/register-claude-code-facts.js';
import {
  registerTestHomes,
  clearTestHomes,
} from '../../../core/agent-identity/__tests__/agent-home-fixture.js';
import {
  initAgentIdentityService,
  resetAgentIdentityService,
} from '../../../core/agent-identity/index.js';
import { initConfigManager } from '../../../core/config-manager.js';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import { composeDorkOsCapabilityRegistry } from '../../../core/self-description/dorkos-registry.js';
import { registeredRoomTimeline } from '../../connector-mcp/__tests__/room-timeline.fixture.js';
import { ClaudeCodeRuntime } from '../claude-code-runtime.js';
import { composeDorkOsToolServer } from '../../../../startup/agent-tool-reach/in-session-tools.js';
import { sdkSimpleText, wrapSdkQuery } from './sdk-scenarios.js';

vi.mock(import('@anthropic-ai/claude-agent-sdk'), async (original) => ({
  ...(await original()),
  query: vi.fn(),
}));

it('posts one addressed Claude Code room reply and keeps an unaddressed turn private', async () => {
  registerClaudeCodeFacts();
  const home = await realpath(await mkdtemp(path.join(tmpdir(), 'claude-room-')));
  const dorkHome = path.join(home, 'test-config');
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('CLAUDE_CONFIG_DIR', undefined);
  vi.stubEnv('DORK_HOME', dorkHome);
  await initBoundary(home);
  initConfigManager(dorkHome);
  registerTestHomes([home]);
  const db = createTestDb();
  initAgentIdentityService(db);
  const mesh = new MeshCore({ db, defaultScanRoot: home, logger: noopLogger });
  await mesh.registerByPath(home, {
    name: 'Tool turn fixture',
    runtime: 'claude-code',
    capabilities: [],
  });
  const runtime = new ClaudeCodeRuntime(dorkHome, home);
  runtime.setMeshCore(mesh);
  runtime.setSessionSettings(runtimeRegistry);
  async function close() {
    await runtime.endSessionsWhere(() => true);
    mesh.close();
    resetAgentIdentityService();
    clearTestHomes();
    if (db.$client.open) db.$client.close();
    await rm(home, { recursive: true, force: true });
  }
  await registeredRoomTimeline({ db, mesh, home, runtime, close }, async (rooms) => {
    const registry = composeDorkOsCapabilityRegistry({ logger: noopLogger, roomDeps: { rooms } });
    const deps = { dorkHome, defaultCwd: home, transcriptReader: { listSessions: async () => [] } };
    runtime.setMcpServerFactory((session, id, launch) => ({
      dorkos: composeDorkOsToolServer(
        deps,
        session,
        id,
        undefined,
        registry,
        launch?.hiddenToolNames,
        launch?.identity,
        launch?.connectorTools
      ),
    }));
    return async (text, reply) => {
      vi.mocked(query, { partial: true }).mockImplementationOnce(({ options, prompt }) => {
        async function* sdk() {
          const id = options?.sessionId;
          const server = options?.mcpServers?.dorkos;
          if (!id || server?.type !== 'sdk' || typeof prompt === 'string')
            throw new Error('Expected a fresh in-session Claude launch');
          const [local, remote] = InMemoryTransport.createLinkedPair();
          const client = new Client({ name: 'fixture-room-member', version: '1' });
          try {
            await Promise.all([server.instance.connect(remote), client.connect(local)]);
            // Keep the SDK stream alive until the runtime closes its input on teardown.
            for await (const _message of prompt) {
              for await (const frame of sdkSimpleText(text, id)) {
                if (frame.type === 'result') await reply(client);
                yield frame;
              }
            }
          } finally {
            await client.close();
          }
        }
        return wrapSdkQuery(sdk());
      });
    };
  });
  expect(query).toHaveBeenCalledTimes(2);
});

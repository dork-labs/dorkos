/**
 * D10 (spec `computer-side-starts-alone` §5.9): `browser_screenshot`, a home-only
 * computer tools kit tool, called the way Codex calls it (the loopback server,
 * through the tools port) and the way Claude Code calls it (its in-process SDK
 * glue). The picture arrives on both, and inside the 512 KiB output bound.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { noopLogger } from '@dorkos/shared/logger';
import { AGENT_COMPUTER_MAX_TOOL_OUTPUT_BYTES } from '@dorkos/shared/session-relay-agent-computer';
import { composeRegistry } from '../../../../core/capabilities/index.js';
import { uiDomain } from '../../../../core/self-description/dorkos-registry.js';
import { docChannelDomain } from '../../../../canvas/doc-channel/grant-capabilities.js';
import { createServerPrincipal } from '../../../../connectors/principal/server-principal.js';
import { devtoolsCaptureStore } from '../../../../session/devtools-capture-store.js';
import {
  disposeProjector,
  getOrCreateProjector,
} from '../../../../session/session-state-projector.js';
import { inSessionCapabilityTools } from '../../../../../startup/agent-tool-reach/in-session-tools.js';
import { agentToolsTestServer } from '../../../connector-mcp/__tests__/agent-tools-test-server.js';
import { registerInSessionTools } from '../index.js';

const SESSION_ID = 'session-d10';
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A PNG's base64: its signature, then `padding` bytes. */
function pngOf(padding: number): string {
  return Buffer.concat([SIGNATURE, Buffer.alloc(padding, 7)]).toString('base64');
}

const registry = composeRegistry([uiDomain, docChannelDomain], { logger: noopLogger });

/** Answer the next screenshot request with this picture, as the preview's shim would. */
function previewAnswers(data: string): void {
  const awaitScreenshot = devtoolsCaptureStore.awaitScreenshot.bind(devtoolsCaptureStore);
  vi.spyOn(devtoolsCaptureStore, 'awaitScreenshot').mockImplementationOnce((requestId, ...rest) => {
    const waiting = awaitScreenshot(requestId, ...rest);
    queueMicrotask(() =>
      devtoolsCaptureStore.ingest(SESSION_ID, {
        seq: 2,
        console: [],
        network: [],
        screenshot: { requestId, dataUrl: `data:image/png;base64,${data}` },
      })
    );
    return waiting;
  });
}

async function connect(built: McpServer | Promise<McpServer>): Promise<Client> {
  const server = await built;
  const client = new Client({ name: 'd10-probe', version: '0.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

/** Codex's door: the loopback server, through the tools port. */
function codex(): Promise<Client> {
  const principal = createServerPrincipal({
    kind: 'runtime',
    owner: { kind: 'local_install', installationId: 'install-d10' },
    bindingId: 'binding-d10',
    runtime: 'codex',
    canonicalSessionId: SESSION_ID,
    agentId: '01JQXYZAGENTD1000000000000',
    agentPath: '/agents/pim',
    canonicalCwd: '/work/pim',
  });
  return connect(
    agentToolsTestServer(registry, principal, {
      agentPath: '/agents/pim',
      displayName: 'Pim',
      createdAt: '2026-12-22T00:00:00.000Z',
    })
  );
}

/** Claude Code's door: its in-process SDK glue. */
function claudeCode(): Promise<Client> {
  const server = createSdkMcpServer({ name: 'dorkos', version: '1.0.0' });
  registerInSessionTools(
    server.instance,
    inSessionCapabilityTools(registry, {
      facts: async () => ({ sessionId: SESSION_ID, cwd: '/work/pim' }),
    })
  );
  return connect(server.instance);
}

const doors = { codex, 'claude-code': claudeCode } as const;

describe('browser_screenshot through both doors (D10)', () => {
  beforeEach(() => {
    getOrCreateProjector(SESSION_ID);
    devtoolsCaptureStore.ingest(SESSION_ID, { seq: 1, console: [], network: [] });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    disposeProjector(SESSION_ID);
    devtoolsCaptureStore.clear();
  });

  for (const [door, open] of Object.entries(doors)) {
    it(`the picture arrives on ${door}, inside the output bound (D10)`, async () => {
      const data = pngOf(64 * 1024);
      previewAnswers(data);
      const client = await open();
      const result = (await client.callTool({
        name: 'browser_screenshot',
        arguments: {},
      })) as CallToolResult;

      expect(result.isError, door).toBeFalsy();
      const image = result.content.find((block) => block.type === 'image');
      expect(image, door).toEqual({ type: 'image', data, mimeType: 'image/png' });
      expect(Buffer.byteLength(JSON.stringify(result.content))).toBeLessThanOrEqual(
        AGENT_COMPUTER_MAX_TOOL_OUTPUT_BYTES
      );
    });
  }

  it('a picture past the bound never reaches Codex whole (D10)', async () => {
    previewAnswers(pngOf(AGENT_COMPUTER_MAX_TOOL_OUTPUT_BYTES));
    const client = await codex();
    const result = (await client.callTool({
      name: 'browser_screenshot',
      arguments: {},
    })) as CallToolResult;

    expect(result.content.some((block) => block.type === 'image')).toBe(false);
    expect(Buffer.byteLength(JSON.stringify(result.content))).toBeLessThanOrEqual(
      AGENT_COMPUTER_MAX_TOOL_OUTPUT_BYTES
    );
    expect(JSON.stringify(result.content)).toContain('too large');
  });
});

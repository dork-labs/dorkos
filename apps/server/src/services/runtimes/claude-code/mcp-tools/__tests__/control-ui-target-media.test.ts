/**
 * `control_ui` putting a LOCAL picture on a room's canvas — the case that used
 * to report success while every other member saw a card saying the file was
 * not theirs to view.
 *
 * Driven through the real SDK server and a real room service, over a real
 * filesystem: what matters is that the document that lands on the room's table
 * points at a copy the room can serve, and that a file outside the agent's own
 * folders is refused out loud instead of being reported as shared.
 *
 * @vitest-environment node
 * @module services/runtimes/claude-code/mcp-tools/tests/control-ui-target-media
 */
import { withInnerReads } from '../../../../session/browser-seat/__tests__/inner-read-fixture.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const uploads = { maxFileSize: 1024 * 1024, maxFiles: 3, allowedTypes: ['*/*'] };
vi.mock('../../../../core/config-manager.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../core/config-manager.js')>()),
  configManager: {
    get: (section: string) => (section === 'uploads' ? uploads : undefined),
    set: () => {},
  },
}));

import { createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { noopLogger } from '@dorkos/shared/logger';
import { isRoomCanvasMediaUrl } from '@dorkos/shared/canvas-media-url';
import { inSessionCapabilityTools } from '../../../../../startup/agent-tool-reach/in-session-tools.js';
import { registerInSessionTools } from '../index.js';
import { composeRegistry } from '../../../../core/capabilities/index.js';
import { initBoundary } from '../../../../../lib/boundary.js';
import { uiDomain } from '../../../../core/self-description/dorkos-registry.js';
import { docChannelDomain } from '../../../../canvas/doc-channel/grant-capabilities.js';
import { uiTurnFacts } from '../../../../session/browser-seat/ui-turn-facts.js';
import { findRoomCanvasMedia } from '../../../../rooms/canvas/room-canvas-media.js';
import { setRoomService } from '../../../../rooms/index.js';
import {
  disposeProjector,
  getOrCreateProjector,
} from '../../../../session/session-state-projector.js';
import {
  agentLookupFor,
  createRoomHarness,
  scriptedRunner,
  type RoomHarness,
} from '../../../../rooms/__tests__/room-test-harness.js';
import { registerClaudeCodeFacts } from '../../../../../startup/register-claude-code-facts.js';

// What the server's startup registers (DOR-4928): unregistered, the protected-path policy
// refuses every path and turn code knows no Claude transcript.
registerClaudeCodeFacts();

const SESSION_ID = 'session-ana-media';

/** A one-pixel PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

describe('control_ui putting a local file on a room', () => {
  let root: string;
  let anaPath: string;
  let benPath: string;
  let harness: RoomHarness;
  let backend: string;
  let client: Client;
  let ana: string;

  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'dorkos-ui-media-')));
    anaPath = path.join(root, 'agents', 'ana');
    benPath = path.join(root, 'agents', 'ben');
    await fs.mkdir(path.join(anaPath, 'studio'), { recursive: true });
    await fs.mkdir(benPath, { recursive: true });
    await fs.writeFile(path.join(anaPath, 'studio', 'board.png'), PNG);
    await fs.writeFile(path.join(benPath, 'private.png'), PNG);
    await initBoundary(root);
    vi.stubEnv('DORK_HOME', path.join(root, 'dork'));

    harness = createRoomHarness({
      agents: agentLookupFor({
        [anaPath]: { name: 'ana', displayName: 'Ana', responseMode: 'always' },
        [benPath]: { name: 'ben', displayName: 'Ben', responseMode: 'always' },
      }),
      runner: scriptedRunner(() => null),
    });
    setRoomService(harness.service);
    backend = harness.service.createRoom(
      { kind: 'channel', title: 'Studio', members: [], agentPaths: [anaPath] },
      harness.viewer
    ).id;
    ana = harness.authors.resolveAgent(anaPath, 'Ana').id;

    uiTurnFacts.clear();
    const registry = composeRegistry([uiDomain, docChannelDomain], { logger: noopLogger });
    const server = createSdkMcpServer({
      name: 'dorkos',
      version: '1.0.0',
    });
    registerInSessionTools(
      server.instance,
      inSessionCapabilityTools(registry, {
        facts: async () =>
          withInnerReads({
            sessionId: SESSION_ID,
            cwd: anaPath,
            identity: {
              agentPath: anaPath,
              displayName: 'Ana',
              createdAt: '2026-01-01T00:00:00.000Z',
            },
          }),
      })
    );
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'media-probe', version: '0.0.0' });
    await Promise.all([server.instance.connect(serverTransport), client.connect(clientTransport)]);
    getOrCreateProjector(SESSION_ID).ingest({ type: 'turn_start' } as never);
  });

  afterEach(async () => {
    disposeProjector(SESSION_ID);
    uiTurnFacts.clear();
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  });

  /** Call `control_ui` the way a model does, and read its JSON answer back. */
  async function controlUi(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const result = (await client.callTool({
      name: 'control_ui',
      arguments: args,
    })) as CallToolResult;
    const text = result.content.find((block) => block.type === 'text');
    return JSON.parse((text as { text: string }).text) as Record<string, unknown>;
  }

  it('copies the picture into the room, so the document points at something members can load', async () => {
    const answer = await controlUi({
      action: 'open_canvas',
      content: { type: 'image', src: path.join(anaPath, 'studio', 'board.png'), alt: 'Board' },
      target: { roomId: backend },
    });
    expect(answer).toMatchObject({ success: true, target: 'room', roomId: backend });

    const [document] = harness.service.canvas.list(backend);
    const src = (document.content as { src: string }).src;
    expect(isRoomCanvasMediaUrl(src, backend)).toBe(true);
    const found = await findRoomCanvasMedia(
      path.join(root, 'dork', 'rooms'),
      backend,
      src.split('/').pop()!
    );
    expect(found?.contentType).toBe('image/png');
  });

  it('refuses a file outside the agent’s own folders, and puts nothing on the table', async () => {
    const answer = await controlUi({
      action: 'open_canvas',
      content: { type: 'image', src: path.join(benPath, 'private.png') },
      target: { roomId: backend },
    });
    // Refused before the copy step even runs (DOR-3519): the error names the path.
    expect(answer).toMatchObject({ success: false, code: 'OUTSIDE_FOLDER' });
    expect(String(answer.error)).toContain(path.join(benPath, 'private.png'));
    expect(String(answer.error)).toContain('The canvas only shows files from your folder');
    expect(harness.service.canvas.list(backend)).toHaveLength(0);
  });

  it('copies the picture on the room-turn path too, the one the report came from', async () => {
    uiTurnFacts.bindTurn(SESSION_ID, {
      roomTurn: { roomId: backend, authorId: ana, turnId: 'room-turn-1', cwd: anaPath },
    });
    const answer = await controlUi({
      action: 'open_canvas',
      content: { type: 'image', src: 'studio/board.png' },
    });
    expect(answer).toMatchObject({ success: true, target: 'room', roomId: backend });

    const [document] = harness.service.canvas.list(backend);
    const src = (document.content as { src: string }).src;
    expect(isRoomCanvasMediaUrl(src, backend)).toBe(true);
    // The event the room turn's collector reads carries the copy, not the path.
    const sent = (getOrCreateProjector(SESSION_ID).peekInProgressTurn() ?? []).filter(
      (event) => event.type === 'ui_command'
    ) as unknown as { command: { content: { src: string } } }[];
    expect(sent.at(-1)?.command.content.src).toBe(src);
  });
});

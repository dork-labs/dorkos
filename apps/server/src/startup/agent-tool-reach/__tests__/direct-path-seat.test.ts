/**
 * The browser seat on the one in-session path that skips the tools port: a
 * chat with no registered agent (spec `computer-side-starts-alone` §5.11).
 * `get_ui_state`, `read_canvas_document` and a targeted room write answer as
 * they did before their reads and writes moved behind the port's inner calls:
 * the canvas, the document, and the "not an agent" refusal. The registry, gate,
 * canvas and rooms are real; the session is the one the glue hands over.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { noopLogger } from '@dorkos/shared/logger';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  composeRegistry,
  initCapabilityTierGate,
  resetCapabilityTierGate,
  resetPermissionGate,
} from '../../../services/core/capabilities/index.js';
import { initPermissionGate } from '../../../services/core/capabilities/permission-enforcement.js';
import { ApprovalService } from '../../../services/core/approvals/index.js';
import type { AgentToolDeps } from '../../../services/core/agent-tool-kit/agent-tool-kit.js';
import { uiDomain } from '../../../services/core/self-description/dorkos-registry.js';
import { docChannelDomain } from '../../../services/canvas/doc-channel/grant-capabilities.js';
import { canvasSeatDomain } from '../../../services/canvas/seat/session-document-capability.js';
import { roomsSeatDomain } from '../../../services/rooms/seat/room-canvas-state-capability.js';
import {
  CanvasDocumentStore,
  CanvasService,
  setCanvasService,
} from '../../../services/canvas/index.js';
import { setRoomService } from '../../../services/rooms/index.js';
import { uiTurnFacts } from '../../../services/session/browser-seat/ui-turn-facts.js';
import {
  agentLookupFor,
  createRoomHarness,
  scriptedRunner,
} from '../../../services/rooms/__tests__/room-test-harness.js';
import { inSessionToolReach } from '../in-session-tools.js';

const SESSION = 'chat-no-agent-1';
const FOLDER = '/projects/scratch';
const ANA = '/agents/ana';

let roomId: string;

/** The in-session tools as a launch builds them for a chat whose folder is nobody's agent. */
function tools() {
  const registry = composeRegistry(
    [uiDomain, docChannelDomain, canvasSeatDomain, roomsSeatDomain],
    { logger: noopLogger }
  );
  const deps = {
    defaultCwd: FOLDER,
    dorkHome: '/made-up/home',
    // Nobody's registered agent: the call skips the port.
    meshCore: { getSubjectByPath: () => undefined },
  } as unknown as AgentToolDeps;
  return inSessionToolReach({
    deps,
    registry: () => registry,
    marketplaceDeps: () => undefined,
  })({
    session: { eventQueue: [], cwd: FOLDER, sdkSessionId: SESSION },
    sessionId: SESSION,
    identity: { kind: 'none' },
    hiddenToolNames: new Set(),
    connectorTools: false,
    liveFacts: () => ({ cwd: FOLDER, turnSessionIds: [SESSION] }),
  });
}

/** The JSON a tool answered, error or not. */
function answerOf(result: CallToolResult): Record<string, unknown> {
  const text = (result.content as { type: string; text?: string }[]).find(
    (block) => block.type === 'text'
  )?.text;
  return JSON.parse(text ?? '{}') as Record<string, unknown>;
}

beforeEach(() => {
  initCapabilityTierGate({ approvals: new ApprovalService(createTestDb()) });
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => undefined,
  });
  const harness = createRoomHarness({
    agents: agentLookupFor({ [ANA]: { name: 'ana', displayName: 'Ana', responseMode: 'always' } }),
    runner: scriptedRunner(() => null),
  });
  setRoomService(harness.service);
  roomId = harness.service.createRoom(
    { kind: 'channel', title: 'Backend', members: [], agentPaths: [ANA] },
    harness.viewer
  ).id;
  setCanvasService(
    new CanvasService({
      documents: new CanvasDocumentStore(createTestDb()),
      channels: { publish: () => {}, viewers: () => 0 },
    })
  );
  uiTurnFacts.clear();
});

afterEach(() => {
  resetCapabilityTierGate();
  resetPermissionGate();
  uiTurnFacts.clear();
});

describe('a chat with no registered agent', () => {
  it('reads its own canvas with get_ui_state and read_canvas_document, as before', async () => {
    const seat = tools();
    const opened = answerOf(
      await seat.call('control_ui', {
        action: 'open_canvas',
        content: { type: 'markdown', content: 'Water the garden.', title: 'Chores' },
      })
    );
    expect(opened).toMatchObject({ success: true, documentId: expect.any(String) });

    const state = await seat.call('get_ui_state', {});
    expect(state.isError).not.toBe(true);
    expect(answerOf(state)).toMatchObject({
      canvas: { documents: [expect.objectContaining({ id: opened.documentId, title: 'Chores' })] },
    });

    const read = await seat.call('read_canvas_document', { documentId: opened.documentId });
    expect(read.isError).not.toBe(true);
    expect(answerOf(read)).toMatchObject({
      content: { type: 'markdown', content: 'Water the garden.' },
    });
  });

  it('is told it is not an agent when it targets a room, as before', async () => {
    const result = await tools().call('control_ui', {
      action: 'open_canvas',
      content: { type: 'markdown', content: 'Hello.', title: 'Note' },
      target: { roomId },
    });
    expect(result.isError).toBe(true);
    expect(answerOf(result)).toMatchObject({
      success: false,
      target: 'room',
      roomId,
      reason: expect.stringContaining('This session is not an agent'),
    });
  });
});

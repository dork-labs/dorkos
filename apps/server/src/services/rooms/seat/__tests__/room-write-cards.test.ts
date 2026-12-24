/**
 * A `control_ui` room write never puts two cards in front of a person (spec
 * `computer-side-starts-alone` §5.11). The write reaches the room as an inner
 * call (`rooms.apply_canvas_command`, an `act` tool with no area, like
 * `control_ui`), which the gate decides on its own; if it could ask, one write
 * would raise a second card. An `act` tool with no area runs unasked whatever
 * the preset or the agent's own setting, and neither is held in a turn that
 * read outside words, so even under the strictest settings there are (Careful,
 * the agent asking for both actions, a marked turn) the write asks nobody.
 * Red when the inner write is held in a marked turn. The gate, approvals,
 * rooms and canvas are real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamEvent } from '@dorkos/shared/types';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import { createTestDb } from '@dorkos/test-utils/db';
import { ApprovalService } from '../../../core/approvals/index.js';
import {
  composeRegistry,
  initCapabilityTierGate,
  resetCapabilityTierGate,
  resetPermissionGate,
  type CapabilityRegistry,
} from '../../../core/capabilities/index.js';
import { initPermissionGate } from '../../../core/capabilities/permission-enforcement.js';
import { markRunningTurnOutsider, recordTurnLevels } from '../../../core/turn-power/turn-levels.js';
import { setContinuationHoldDb } from '../../../core/turn-power/continuation-hold.js';
import { resetLiveOutsiderTurns } from '../../../core/turn-power/live-outsider-turns.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { uiDomain } from '../../../core/self-description/dorkos-registry.js';
import { docChannelDomain } from '../../../canvas/doc-channel/grant-capabilities.js';
import { canvasSeatDomain } from '../../../canvas/seat/session-document-capability.js';
import { CanvasDocumentStore, CanvasService, setCanvasService } from '../../../canvas/index.js';
import { eventFanOut } from '../../../core/event-fan-out.js';
import { uiTurnFacts } from '../../../session/browser-seat/ui-turn-facts.js';
import { setRoomService } from '../../index.js';
import {
  agentLookupFor,
  createRoomHarness,
  scriptedRunner,
  type RoomHarness,
} from '../../__tests__/room-test-harness.js';
import { roomsSeatDomain } from '../room-canvas-state-capability.js';
import { setSeatRoomTurnReader } from '../seat-room-turn.js';

const ANA = '/agents/ana';
const CHAT = 'chat-room-write-cards-1';
const identity = { agentPath: ANA, displayName: 'Ana', createdAt: '2026-11-17T12:00:00.000Z' };

let harness: RoomHarness;
let approvals: ApprovalService;
let registry: CapabilityRegistry;
let roomId: string;

/** The caller as the tools port hands it, with the port's door through the same registry. */
const asAna = (subCallOf?: string): Record<string, unknown> => ({
  identity,
  sessionId: CHAT,
  cwd: ANA,
  mcpServer: 'in-session',
  retryChannel: 'mcp-argument',
  ...(subCallOf !== undefined
    ? { subCallOf }
    : {
        subCall: async (tool: string, input: unknown) => {
          try {
            const output = await registry.invoke(tool, input, asAna('call-under-test') as never);
            return { ok: true as const, output: JSON.parse(JSON.stringify(output)) };
          } catch (error) {
            const payload = (error as { payload?: unknown }).payload ?? String(error);
            return { ok: false as const, code: 'tool_error', message: JSON.stringify(payload) };
          }
        },
      }),
});

/** One turn of the chat, recorded as the runtime records it, then marked as having read a page. */
async function markedTurn(): Promise<void> {
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'default'
  );
  for await (const _event of runtime.sendMessage(CHAT, 'hi')) {
    // drain
  }
  markRunningTurnOutsider(CHAT, ANA, { kind: 'web', tool: 'WebFetch' });
}

beforeEach(async () => {
  resetLiveOutsiderTurns();
  setContinuationHoldDb(createTestDb());
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  approvals = new ApprovalService(createTestDb());
  initCapabilityTierGate({ approvals });
  initPermissionGate({
    readConfig: () => ({ preset: 'careful', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => ({
      actions: { 'ui.control': 'ask', 'rooms.apply_canvas_command': 'ask' },
    }),
  });
  harness = createRoomHarness({
    agents: agentLookupFor({ [ANA]: { name: 'ana', displayName: 'Ana', responseMode: 'always' } }),
    runner: scriptedRunner(() => null),
  });
  setRoomService(harness.service);
  setCanvasService(
    new CanvasService({
      documents: new CanvasDocumentStore(createTestDb()),
      channels: { publish: () => {}, viewers: () => 0 },
    })
  );
  registry = composeRegistry([uiDomain, docChannelDomain, canvasSeatDomain, roomsSeatDomain], {
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  });
  roomId = harness.service.createRoom(
    { kind: 'channel', title: 'Garden', members: [], agentPaths: [ANA] },
    harness.viewer
  ).id;
  uiTurnFacts.clear();
  uiTurnFacts.bindTurn(CHAT, {
    roomTurn: {
      roomId,
      authorId: harness.authors.resolveAgent(ANA, 'Ana').id,
      turnId: 'turn-1',
      cwd: ANA,
    },
  });
  setSeatRoomTurnReader((sessionId) => uiTurnFacts.read(sessionId).roomTurn);
  await markedTurn();
});

afterEach(() => {
  setSeatRoomTurnReader(undefined);
  uiTurnFacts.clear();
  resetCapabilityTierGate();
  resetPermissionGate();
  setContinuationHoldDb(undefined);
  resetLiveOutsiderTurns();
  vi.restoreAllMocks();
});

describe('a control_ui room write under the strictest settings', () => {
  it('raises no card at all, and the write lands on the room', async () => {
    const answer = await registry.invoke(
      'ui.control',
      { action: 'open_canvas', content: { type: 'json', data: {}, title: 'beans' } },
      asAna() as never
    );
    expect(approvals.listPending()).toEqual([]);
    expect(answer).toMatchObject({ success: true, target: 'room', roomId });
    expect(harness.service.canvas.list(roomId)).toHaveLength(1);
  });
});

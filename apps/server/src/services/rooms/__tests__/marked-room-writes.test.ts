/**
 * The room writes beside `post_to_room` (the census, `room-write-census.test.ts`): a marked turn's
 * merge, new title or topic, new room or new member, canvas verb, and document event or state
 * change into a room with anyone outside the team asks a person first, with its card on the
 * record. The same call into a team-only room, or from a clean turn, runs as before. Driven
 * through the real registry, permission gate and tier gate; only the turn runner stands in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RoomWithRoster } from '@dorkos/shared/room-schemas';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { mockInterruptReceipt } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  initPermissionGate,
  resetPermissionGate,
  resolveCallPermission,
} from '../../core/capabilities/permission-enforcement.js';
import {
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../core/capabilities/tier-enforcement.js';
import { composeRegistry, type CapabilityRegistry } from '../../core/capabilities/index.js';
import { capabilityMcpInputObject } from '../../core/capabilities/mcp-projection.js';
import { ApprovalService } from '../../core/approvals/index.js';
import { eventFanOut } from '../../core/event-fan-out.js';
import type { AgentIdentity } from '../../core/agent-identity/index.js';
import {
  setMarkOutcomeSink,
  type MarkOutcomeRow,
} from '../../core/turn-power/mark-record/mark-outcomes.js';
import { noteChosenTurn, resetChosenTurns } from '../../core/turn-power/full-autonomy.js';
import { recordTurnLevels } from '../../core/turn-power/turn-levels.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../runtimes/claude-code/runtime-constants.js';
import { uiDomain } from '../../core/self-description/dorkos-registry.js';
import { docChannelDomain } from '../../canvas/doc-channel/grant-capabilities.js';
import { registerRoomWriteHolds } from '../../../startup/steps/capability-wiring/room-write-holds.js';
import { registryToolSource } from '../../../startup/agent-tool-reach/registry-tool-source.js';
import { createToolsPort } from '../../tools-port/index.js';
import { roomsDomain } from '../room-capabilities.js';
import { resetFreshnessForTests } from '../messages/room-freshness.js';
import {
  agentLookupFor,
  createRoomHarness,
  roomVoice,
  type RoomHarness,
  type ScriptedTurnRunner,
} from './room-test-harness.js';

const SEAT = 'bo-seat';
const BO: AgentIdentity = {
  agentPath: '/agents/bo',
  displayName: 'Bo',
  createdAt: new Date().toISOString(),
};
const EVENT_ID = '3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b';

/** Record a real turn for the seat, marked or not; only the model stream is replaced. */
async function recordTurn(sessionId: string, marked: boolean): Promise<void> {
  const opts: MessageOpts = marked ? { carriedMarks: { outsider: true } } : {};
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
  for await (const _event of runtime.sendMessage(sessionId, 'turn', opts)) {
    /* drain */
  }
}

describe("a marked turn's other room writes (fewer asks §8.1)", () => {
  let temporaryHome: string;
  let harness: RoomHarness;
  let registry: CapabilityRegistry;
  let room: RoomWithRoster;
  let rows: MarkOutcomeRow[];
  let guestId: string;
  let boId: string;

  /** Every held path, as one call into the room. */
  const calls: Array<[string, () => Record<string, unknown>]> = [
    ['rooms.merge', () => ({ roomId: room.id, summary: 'Add the launch plan' })],
    ['rooms.update', () => ({ roomId: room.id, topic: 'Launch week' })],
    ['rooms.add_members', () => ({ roomId: room.id, members: [guestId] })],
    ['rooms.create', () => ({ kind: 'channel', title: 'launch-2', members: [guestId] })],
    [
      'ui.control',
      () => ({
        action: 'open_canvas',
        content: { type: 'markdown', content: 'The plan' },
        target: { roomId: room.id },
      }),
    ],
    [
      'ui.send_canvas_event',
      () => ({ documentId: 'doc-room', eventId: EVENT_ID, type: 'plan.updated', payload: {} }),
    ],
    [
      'ui.patch_canvas_state',
      () => ({
        documentId: 'doc-room',
        eventId: EVENT_ID,
        expectedStateRev: 0,
        operations: [{ op: 'set', path: '/plan', value: 'ship' }],
      }),
    ],
  ];

  const addGuest = () =>
    harness.store.addMember({
      roomId: room.id,
      authorId: guestId,
      responseMode: 'mention-only',
      joinedAt: new Date().toISOString(),
    });
  const addBridge = () =>
    harness.bridges.createBridge({
      roomId: room.id,
      adapterId: 'telegram-bridge',
      chatId: 'group-chat',
      channelType: 'group',
      platformChatType: 'group',
      bindingId: 'telegram-binding',
      platformTitle: null,
      deliverNotices: true,
      createdAt: new Date().toISOString(),
    });
  const invoke = (id: string, input: Record<string, unknown>) =>
    registry.invoke(id, input, { identity: BO, sessionId: SEAT, retryChannel: 'mcp-argument' });
  const permission = (id: string, input: Record<string, unknown>) =>
    resolveCallPermission({ action: registry.get(id)!, identity: BO, sessionId: SEAT, input });

  beforeEach(() => {
    temporaryHome = mkdtempSync(join(tmpdir(), 'marked-room-writes-'));
    vi.stubEnv('DORK_HOME', temporaryHome);
    vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
    initPermissionGate({
      readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
      readAgentPermissions: async () => undefined,
    });
    initCapabilityTierGate({ approvals: new ApprovalService(createTestDb()) });
    resetFreshnessForTests();
    resetChosenTurns();
    rows = [];
    setMarkOutcomeSink((row) => rows.push(row));
    const runner: ScriptedTurnRunner = {
      turns: [],
      interrupted: [],
      ...roomVoice(),
      interrupt: () => Promise.resolve(mockInterruptReceipt('not-running')),
      async run(request) {
        const sessionId = request.sessionId ?? SEAT;
        request.onSessionBound(sessionId);
        return { sessionId, text: null };
      },
    };
    harness = createRoomHarness({
      agents: agentLookupFor({
        '/agents/bo': { name: 'bo', displayName: 'Bo', responseMode: 'mention-only' },
      }),
      runner,
      operatorName: () => 'Casey',
      isOwnerMadeAgent: () => true,
    });
    registry = composeRegistry([roomsDomain, uiDomain, docChannelDomain], {
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      roomDeps: { rooms: harness.service },
    });
    room = harness.service.createRoom(
      { kind: 'channel', title: 'launch', members: [], agentPaths: ['/agents/bo'] },
      harness.viewer
    );
    boId = harness.authors.resolveAgent('/agents/bo', 'Bo').id;
    harness.store.bindRoomSession(room.id, boId, SEAT, new Date().toISOString());
    guestId = harness.authors.resolve({
      kind: 'human',
      naturalKey: 'user:guest-account',
      displayName: 'Taylor',
    }).id;
    registerRoomWriteHolds({
      rooms: () => harness.service,
      isOwnerMadeAgent: () => true,
      channelScope: (documentId) =>
        documentId === 'doc-room' ? `room:${room.id}` : 'session:bo-own-chat',
      roomTurnOf: (sessionId) => (sessionId === SEAT ? room.id : undefined),
    });
  });

  afterEach(async () => {
    try {
      await harness.service.triggersIdle();
    } finally {
      registerRoomWriteHolds();
      setMarkOutcomeSink(undefined);
      resetCapabilityTierGate();
      resetPermissionGate();
      resetChosenTurns();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      harness.db.$client.close();
      rmSync(temporaryHome, { recursive: true, force: true });
    }
  });

  it('takes the approval token on every held tool, so a late yes can be used', () => {
    for (const [id] of calls) {
      expect(capabilityMcpInputObject(registry.get(id)!).shape, id).toHaveProperty('approvalToken');
    }
  });

  for (const [id, input] of calls) {
    for (const [who, addOutsider] of [
      ['a guest', () => addGuest()],
      ['a Telegram or Slack bridge', () => addBridge()],
    ] as const) {
      it(`${id} asks a person first in a room with ${who}, and records the card`, async () => {
        addOutsider();
        await recordTurn(SEAT, true);
        await expect(invoke(id, input())).rejects.toMatchObject({
          decision: { payload: { status: 'approval_required', capabilityId: id } },
        });
        expect(rows).toEqual([expect.objectContaining({ kind: 'card', action: id })]);
      });
    }

    it(`${id} runs as before in a team-only room`, async () => {
      await recordTurn(SEAT, true);
      // A new room or member is judged by who it brings in: here, an agent the owner made.
      const call =
        id === 'rooms.create' || id === 'rooms.add_members'
          ? { ...input(), members: [boId] }
          : input();
      expect((await permission(id, call))?.state).not.toBe('ask');
    });

    it(`${id} runs as before from a clean turn in a room with a guest`, async () => {
      addGuest();
      await recordTurn(SEAT, false);
      expect((await permission(id, input()))?.state).not.toBe('ask');
    });
  }

  it('refuses a merge when nobody can answer, and records the refusal', async () => {
    addGuest();
    await recordTurn(SEAT, true);
    noteChosenTurn(SEAT, { asks: 'when-risky', reach: 'workspace' }, true);
    await expect(invoke('rooms.merge', calls[0]![1]())).rejects.toThrow(/nobody is watching/);
    expect(rows).toEqual([
      expect.objectContaining({ kind: 'refusal', action: 'rooms.merge', gate: 'unattended' }),
    ]);
  });

  it('asks before a merge in a chat set to Full too, since it reaches outside the team', async () => {
    addGuest();
    await recordTurn(SEAT, true);
    noteChosenTurn(SEAT, { asks: 'never', reach: 'everything' }, false);
    expect(await permission('rooms.merge', calls[0]![1]())).toMatchObject({
      state: 'ask',
      forOutsideWords: true,
    });
  });

  it('holds a canvas verb from a room turn with no target, and leaves the chat’s own canvas', async () => {
    addGuest();
    await recordTurn(SEAT, true);
    const open = { action: 'open_canvas', content: { type: 'markdown', content: 'The plan' } };
    expect(await permission('ui.control', open)).toMatchObject({ state: 'ask' });
    expect(await permission('ui.control', { action: 'close_canvas' })).toBeNull();
    // A command that can't be read can't be judged: it holds.
    expect(await permission('ui.control', { action: 'not_an_action' })).toMatchObject({
      state: 'ask',
    });
    const own = { documentId: 'doc-own', eventId: EVENT_ID, type: 'plan.updated', payload: {} };
    expect(await permission('ui.send_canvas_event', own)).toBeNull();
  });

  it("holds a marked turn's merge that reaches the tools port: the hold runs on the space side (C8)", async () => {
    // The computer reaches DorkOS tools only through the tools port, whose source is the
    // space's registry. A computer-side registry with no holds would run this merge.
    addGuest();
    await recordTurn(SEAT, true);
    const AGENT_ID = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
    const RUN_ID = '01HZY8X3K7Q4M2N6P9R5T1V0WD';
    const port = createToolsPort({
      source: registryToolSource(registry),
      runs: {
        runOfBinding: () => undefined,
        liveRunOf: (chatId) =>
          chatId === SEAT
            ? {
                id: RUN_ID,
                sessionId: SEAT,
                agentId: AGENT_ID,
                status: 'running',
                startedAt: new Date().toISOString(),
                endedAt: null,
                endingDetail: {},
                seat: null,
                ownerEpoch: 'epoch-c8',
              }
            : undefined,
        agentPaused: () => false,
      },
      tellLeftOut: () => {},
    });
    const result = await port.callInProcess(
      { agentId: AGENT_ID, sessionId: SEAT, runId: RUN_ID },
      {
        transport: 'in-process',
        agentId: AGENT_ID,
        sessionId: SEAT,
        runId: RUN_ID,
        facts: async () => ({ identity: BO, sessionId: SEAT, retryChannel: 'mcp-argument' }),
        runtimeHiddenToolNames: new Set(),
        connectorTools: false,
      },
      'merge_to_room_main',
      calls[0]![1](),
      undefined
    );
    expect(JSON.stringify(result)).toContain('approval_required');
    expect(rows).toEqual([expect.objectContaining({ kind: 'card', action: 'rooms.merge' })]);
  });

  it('leaves a lead change alone: it carries no words', async () => {
    addGuest();
    await recordTurn(SEAT, true);
    expect((await permission('rooms.update', { roomId: room.id, lead: null }))?.state).not.toBe(
      'ask'
    );
  });
});

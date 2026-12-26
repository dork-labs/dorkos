/**
 * A marked turn's own post into a room with anyone outside the team in it asks a person first,
 * or is refused when nobody can answer, with the card or refusal on the record (spec `fewer-asks`
 * §8.2.1). A team-only room, and a clean turn anywhere, post as before. Driven through the real
 * registry, permission gate and tier gate; only the turn runner stands in.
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
} from '../../core/capabilities/permission-enforcement.js';
import {
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../core/capabilities/tier-enforcement.js';
import { composeRegistry, type CapabilityRegistry } from '../../core/capabilities/index.js';
import {
  capabilityMcpInputObject,
  invokeCapabilityAsMcpResult,
} from '../../core/capabilities/mcp-projection.js';
import {
  markedHoldByInput,
  registerMarkedHoldByInput,
} from '../../core/capabilities/pre-gate-refusals.js';
import { ApprovalService } from '../../core/approvals/index.js';
import { eventFanOut } from '../../core/event-fan-out.js';
import type { AgentIdentity } from '../../core/agent-identity/index.js';
import {
  setMarkOutcomeSink,
  type MarkOutcomeRow,
} from '../../core/turn-power/mark-record/mark-outcomes.js';
import { noteChosenTurn, resetChosenTurns } from '../../core/turn-power/full-autonomy.js';
import {
  markRunningTurnOutsider,
  marksOf,
  recordTurnLevels,
} from '../../core/turn-power/turn-levels.js';
import { resetLiveOutsiderTurns } from '../../core/turn-power/live-outsider-turns.js';
import { setOutsideTextPort } from '../../core/turn-power/mark-record/outside-text-switch.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../runtimes/claude-code/runtime-constants.js';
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
const agents = agentLookupFor({
  '/agents/bo': { name: 'bo', displayName: 'Bo', responseMode: 'mention-only' },
});
const BO: AgentIdentity = {
  agentPath: '/agents/bo',
  displayName: 'Bo',
  createdAt: new Date().toISOString(),
};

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

describe("a marked turn's own room post (fewer asks §8.2.1)", () => {
  let temporaryHome: string;
  let harness: RoomHarness;
  let registry: CapabilityRegistry;
  let room: RoomWithRoster;
  let mirrored: boolean;
  let rows: MarkOutcomeRow[];
  let approvals: ApprovalService;

  const post = () =>
    registry.invoke(
      'rooms.post',
      { roomId: room.id, text: 'Words a stranger asked for.', confirm: true },
      { identity: BO, sessionId: SEAT, retryChannel: 'mcp-argument' }
    );
  const posts = () =>
    harness.store.listEntries(room.id, { limit: 50 }).filter((entry) => entry.kind === 'post');

  const outsiders: Array<[string, () => void]> = [
    [
      'a guest',
      () =>
        harness.store.addMember({
          roomId: room.id,
          authorId: harness.authors.resolve({
            kind: 'human',
            naturalKey: 'user:guest-account',
            displayName: 'Taylor',
          }).id,
          responseMode: 'mention-only',
          joinedAt: new Date().toISOString(),
        }),
    ],
    [
      'a Telegram or Slack bridge',
      () =>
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
        }),
    ],
    ['a shared space', () => (mirrored = true)],
  ];

  beforeEach(() => {
    temporaryHome = mkdtempSync(join(tmpdir(), 'marked-post-hold-'));
    vi.stubEnv('DORK_HOME', temporaryHome);
    vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
    initPermissionGate({
      readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
      readAgentPermissions: async () => undefined,
    });
    approvals = new ApprovalService(createTestDb());
    initCapabilityTierGate({ approvals });
    resetFreshnessForTests();
    resetChosenTurns();
    mirrored = false;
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
      agents,
      runner,
      operatorName: () => 'Casey',
      isOwnerMadeAgent: () => true,
      mirrorAccess: {
        canRead: () => (mirrored ? true : null),
        hasMirrors: () => mirrored,
        isRevokedMirrorOf: () => false,
      },
    });
    registry = composeRegistry([roomsDomain], {
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      roomDeps: { rooms: harness.service },
    });
    room = harness.service.createRoom(
      { kind: 'channel', title: 'launch', members: [], agentPaths: ['/agents/bo'] },
      harness.viewer
    );
    const bo = harness.authors.resolveAgent('/agents/bo', 'Bo').id;
    harness.store.bindRoomSession(room.id, bo, SEAT, new Date().toISOString());
  });

  afterEach(async () => {
    try {
      await harness.service.triggersIdle();
    } finally {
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

  for (const [who, addOutsider] of outsiders) {
    it(`asks a person first in a room with ${who}, and records the card`, async () => {
      addOutsider();
      await recordTurn(SEAT, true);
      await expect(post()).rejects.toMatchObject({
        decision: { payload: { status: 'approval_required', capabilityId: 'rooms.post' } },
      });
      expect(posts()).toHaveLength(0);
      expect(rows).toEqual([
        expect.objectContaining({ kind: 'card', action: 'rooms.post', outcome: 'asked' }),
      ]);
    });
  }

  it('asks a person first at Don’t ask too, after a read the switch let through (D9)', async () => {
    setOutsideTextPort({ stopAt: () => 'off' });
    try {
      outsiders[1]![1]();
      await recordTurn(SEAT, false);
      markRunningTurnOutsider(SEAT, BO.agentPath, {
        kind: 'web',
        tool: 'WebFetch',
        host: 'example.com',
      });
      // The switch let the read through: the turn itself is unmarked.
      expect(marksOf(SEAT, BO.agentPath).outsider).not.toBe(true);
      await expect(post()).rejects.toMatchObject({
        decision: { payload: { status: 'approval_required', capabilityId: 'rooms.post' } },
      });
      expect(posts()).toHaveLength(0);
    } finally {
      setOutsideTextPort(undefined);
      resetLiveOutsiderTurns();
    }
  });

  it('refuses when nobody can answer, and records the refusal', async () => {
    outsiders[0]![1]();
    await recordTurn(SEAT, true);
    noteChosenTurn(SEAT, { asks: 'when-risky', reach: 'workspace' }, true);
    await expect(post()).rejects.toThrow(/nobody is watching/);
    expect(posts()).toHaveLength(0);
    expect(rows).toEqual([
      expect.objectContaining({ kind: 'refusal', action: 'rooms.post', gate: 'unattended' }),
    ]);
  });

  it('asks in a chat set to Full too, since the post reaches outside the team', async () => {
    outsiders[0]![1]();
    await recordTurn(SEAT, true);
    noteChosenTurn(SEAT, { asks: 'never', reach: 'everything' }, false);
    await expect(post()).rejects.toMatchObject({
      decision: { payload: { status: 'approval_required' } },
    });
    expect(posts()).toHaveLength(0);
  });

  it('holds a room it cannot judge, a caller with no chat, and a check that fails', () => {
    outsiders[0]![1]();
    const call = (input: object, sessionId?: string) =>
      markedHoldByInput('rooms.post', {
        input,
        identity: BO,
        ...(sessionId !== undefined ? { sessionId } : {}),
      });
    expect(call({})).toBe('rooms');
    expect(call({ roomId: room.id })).toBe('rooms');
    expect(call({ roomId: room.id }, SEAT)).toBe('rooms');
    // Another chat of the agent hands the draft to its seat, which posts it under the mark.
    expect(call({ roomId: room.id }, 'bo-other-chat')).toBeUndefined();
    registerMarkedHoldByInput('made-up.action', 'settings', () => {
      throw new Error('could not read');
    });
    expect(markedHoldByInput('made-up.action', { input: {} })).toBe('settings');
  });

  it('posts once on a retry that carries the granted token, and never on any other', async () => {
    outsiders[0]![1]();
    await recordTurn(SEAT, true);
    // The whole MCP path: the tool's own argument check first, then the gate.
    const call = async (extra: object) => {
      const args = capabilityMcpInputObject(registry.get('rooms.post')!).parse({
        roomId: room.id,
        text: 'Words a stranger asked for.',
        confirm: true,
        ...extra,
      });
      const context = { identity: BO, sessionId: SEAT };
      const result = await invokeCapabilityAsMcpResult(registry, 'rooms.post', args, context);
      return JSON.parse((result.content[0] as { text: string }).text) as Record<string, string>;
    };

    const asked = await call({});
    const token = { approvalToken: asked.approvalToken };
    expect(await call(token)).toMatchObject({ reason: 'awaiting_decision' });
    expect(await call({ approvalToken: 'made-up' })).toMatchObject({ reason: 'unknown_token' });
    expect(posts()).toHaveLength(0);

    approvals.grant(asked.approvalId!);
    expect(await call({ ...token, text: 'Other words.' })).toMatchObject({
      reason: 'wrong_action',
    });
    expect(posts()).toHaveLength(0);

    expect(await call(token)).toMatchObject({ posted: true });
    expect(await call(token)).toMatchObject({ reason: 'already_used' });
    expect(posts()).toHaveLength(1);
    await expect(call({ madeUpKey: 'x' })).rejects.toThrow(/madeUpKey/);
  });

  it('posts in a team-only room as before', async () => {
    await recordTurn(SEAT, true);
    await expect(post()).resolves.toMatchObject({ posted: true });
    expect(posts()).toHaveLength(1);
    expect(rows).toEqual([]);
  });

  it('posts from a clean turn in a room with a guest', async () => {
    outsiders[0]![1]();
    await recordTurn(SEAT, false);
    await expect(post()).resolves.toMatchObject({ posted: true });
    expect(rows).toEqual([]);
  });
});

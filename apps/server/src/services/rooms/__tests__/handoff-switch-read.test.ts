/**
 * A draft from a chat the "Outside text" switch let a read through at Don’t ask, handed into a room
 * with someone outside the team in it (fewer asks D9). The hand-off itself is not held: #5995's
 * card exempts a chat that is not the seat. What holds it is further on. A stand-in never posts it,
 * and the seat's own post asks a person first, because a read the switch let through counts for
 * every chat of that agent (`switchLetReadThrough`) and a hand-off never leaves its agent. A clean
 * chat hands off and the seat posts as before. Driven through the real registry, permission and
 * tier gates, service, dispatcher and durable outbox; only the turn runner stands in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RoomEntry, RoomWithRoster } from '@dorkos/shared/room-schemas';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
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
import { ApprovalService } from '../../core/approvals/index.js';
import type { AgentIdentity } from '../../core/agent-identity/index.js';
import {
  setMarkOutcomeSink,
  type MarkOutcomeRow,
} from '../../core/turn-power/mark-record/mark-outcomes.js';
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

const SEAT_WAIT_MS = 2 * 60_000;
const SEAT = 'bo-seat';
const DRAFTING_CHAT = 'bo-drafting-chat';

const agents = agentLookupFor({
  '/agents/bo': { name: 'bo', displayName: 'Bo', responseMode: 'mention-only' },
});

const BO: AgentIdentity = {
  agentPath: '/agents/bo',
  displayName: 'Bo',
  createdAt: new Date().toISOString(),
};

/** Record a real, unmarked turn for the drafting chat; only the model stream is replaced. */
async function recordCleanTurn(sessionId: string): Promise<void> {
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
  for await (const _event of runtime.sendMessage(sessionId, 'draft', {})) {
    /* drain */
  }
}

describe('a hand-off after a read the switch let through at Don’t ask (fewer asks D9)', () => {
  let temporaryHome: string;
  let harness: RoomHarness;
  let registry: CapabilityRegistry;
  let room: RoomWithRoster;
  let bo: string;
  let rows: MarkOutcomeRow[];
  /** Hand-off turns the room chat took. */
  let entered: number;
  /** What the room chat's own post answered, when it was not posted. */
  let seatPostRefused: unknown;
  /** Whether the room chat is held in a long turn, so a stand-in would be due. */
  let busy: boolean;
  let releaseLong: () => void;
  let longTurn: Promise<void>;

  function invoke(id: string, input: Record<string, unknown>, sessionId = DRAFTING_CHAT) {
    return registry.invoke(id, input, { identity: BO, sessionId, retryChannel: 'mcp-argument' });
  }
  function bosPosts(): RoomEntry[] {
    return harness.store
      .listEntries(room.id, { limit: 50 })
      .filter((entry) => entry.kind === 'post' && entry.authorId === bo);
  }
  function claimed(): number {
    const triggers = (harness.service as unknown as { triggers: { claimed: Map<string, unknown> } })
      .triggers;
    return triggers.claimed.size;
  }
  async function reached(predicate: () => boolean, description: string): Promise<void> {
    for (let i = 0; i < 2000; i++) {
      if (predicate()) return;
      await vi.advanceTimersByTimeAsync(0);
      if (i % 50 === 49) await harness.record.worker.runOnce();
    }
    throw new Error(`Did not reach: ${description}`);
  }
  async function handOff(text: string): Promise<void> {
    const { recordFixturePublicSource } = await import('./durable-handoff-fixture.js');
    await recordFixturePublicSource(harness, DRAFTING_CHAT, '/agents/bo', room.id);
    await expect(invoke('rooms.post', { roomId: room.id, text })).resolves.toMatchObject({
      posted: false,
      handedOff: true,
    });
  }
  /** The drafting chat reads a web page; at Don’t ask the switch lets it through, unmarked. */
  function readThroughSwitch(): void {
    markRunningTurnOutsider(DRAFTING_CHAT, BO.agentPath, {
      kind: 'web',
      tool: 'WebFetch',
      host: 'example.com',
    });
    expect(marksOf(DRAFTING_CHAT, BO.agentPath).outsider).not.toBe(true);
  }

  beforeEach(async () => {
    temporaryHome = mkdtempSync(join(tmpdir(), 'handoff-switch-read-'));
    vi.stubEnv('DORK_HOME', temporaryHome);
    initPermissionGate({
      readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
      readAgentPermissions: async () => undefined,
    });
    initCapabilityTierGate({ approvals: new ApprovalService(createTestDb()) });
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date('2026-11-25T09:00:00.000Z'));
    resetFreshnessForTests();
    setOutsideTextPort({ stopAt: () => 'off' });
    rows = [];
    setMarkOutcomeSink((row) => rows.push(row));
    entered = 0;
    seatPostRefused = undefined;
    busy = false;
    longTurn = new Promise<void>((resolve) => {
      releaseLong = resolve;
    });
    const runner: ScriptedTurnRunner = {
      turns: [],
      interrupted: [],
      ...roomVoice(),
      interrupt: () => Promise.resolve(mockInterruptReceipt('not-running')),
      async run(request) {
        const sessionId = request.sessionId ?? SEAT;
        request.onSessionBound(sessionId);
        if (!request.prompt.includes('BEGIN HANDED-OFF DRAFT')) {
          if (busy) await longTurn;
          return { sessionId, text: null };
        }
        entered += 1;
        // The room chat posts the draft as its own post.
        await invoke(
          'rooms.post',
          { roomId: room.id, text: 'seat answer', confirm: true },
          sessionId
        ).catch((error: unknown) => {
          seatPostRefused = error;
        });
        return { sessionId, text: null };
      },
    };
    harness = createRoomHarness({
      agents,
      runner,
      operatorName: () => 'Casey',
      isOwnerMadeAgent: () => true,
    });
    harness.service.handoffs.initializeDurable(() => {});
    registry = composeRegistry([roomsDomain], {
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      roomDeps: { rooms: harness.service },
    });
    room = harness.service.createRoom(
      { kind: 'channel', title: 'launch', members: [], agentPaths: ['/agents/bo'] },
      harness.viewer
    );
    bo = harness.authors.resolveAgent('/agents/bo', 'Bo').id;
    harness.store.bindRoomSession(room.id, bo, SEAT, new Date().toISOString());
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
    await recordCleanTurn(DRAFTING_CHAT);
  });

  afterEach(async () => {
    releaseLong();
    try {
      await vi.advanceTimersByTimeAsync(0);
      await harness.service.triggersIdle();
      await harness.service.handoffs.idle();
    } finally {
      setMarkOutcomeSink(undefined);
      setOutsideTextPort(undefined);
      resetLiveOutsiderTurns();
      resetCapabilityTierGate();
      vi.useRealTimers();
      vi.restoreAllMocks();
      resetPermissionGate();
      vi.unstubAllEnvs();
      harness.db.$client.close();
      rmSync(temporaryHome, { recursive: true, force: true });
    }
  });

  it('the room chat’s own post of it asks a person first, and nothing is posted', async () => {
    readThroughSwitch();
    await invoke('rooms.read_history', { roomId: room.id, limit: 20 });
    await handOff('Words from a page.');

    await reached(() => seatPostRefused !== undefined, 'the room chat tries to post it');
    expect(entered).toBe(1);
    expect(seatPostRefused).toMatchObject({
      decision: { payload: { status: 'approval_required', capabilityId: 'rooms.post' } },
    });
    expect(bosPosts()).toHaveLength(0);
    expect(rows).toContainEqual(
      expect.objectContaining({ kind: 'card', action: 'rooms.post', sessionId: SEAT })
    );
  });

  it('a busy room chat’s stand-in never posts it, and the refusal is on the record', async () => {
    busy = true;
    harness.service.post(room.id, harness.viewer, {
      authorId: harness.human,
      text: '@bo please run the long job',
    });
    await reached(() => claimed() > 0, 'the long room turn holds its claim');
    await invoke('rooms.read_history', { roomId: room.id, limit: 20 });
    readThroughSwitch();
    await handOff('Words from a page.');

    await vi.advanceTimersByTimeAsync(SEAT_WAIT_MS * 2);
    expect(bosPosts()).toHaveLength(0);
    expect(rows).toContainEqual(
      expect.objectContaining({
        kind: 'refusal',
        gate: 'room-stand-in',
        sessionId: DRAFTING_CHAT,
        outcome: 'rerouted',
      })
    );
  });

  it('a clean chat’s draft is handed off and posted as before', async () => {
    await invoke('rooms.read_history', { roomId: room.id, limit: 20 });
    await handOff('A plain update.');

    await reached(() => bosPosts().length === 1, 'the room chat posts it');
    expect(entered).toBe(1);
    expect(seatPostRefused).toBeUndefined();
    expect(rows).toEqual([]);
  });
});

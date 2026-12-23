/**
 * A draft from a chat the "Outside text" switch let a read through at Don’t ask, handed into a room
 * with someone outside the team in it (fewer asks D9). The hand-off is refused when the draft is
 * accepted, ahead of the seat check, so nothing is left for the room chat or a stand-in to post:
 * not after the drafting chat's next clean or room turn clears its switch read, and not when it
 * also took the room's own words. The room chat's own post into the room it answered asks first
 * while any chat of its agent holds a read the switch let through (the same-room reply rule's
 * let-through hook). A clean chat, and a team-only room, hand off as before. Driven through the
 * real registry, permission and tier gates, service, dispatcher and durable outbox; only the turn
 * runner stands in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RoomEntry, RoomWithRoster } from '@dorkos/shared/room-schemas';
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
import { resetSwitchReads } from '../../core/turn-power/mark-record/switch-reads.js';
import {
  noteRoomOwnWords,
  ownRoomSource,
} from '../../core/turn-power/mark-record/own-room-words.js';
import {
  allowOwnRoomReply,
  isOwnRoomPost,
  setLetThroughReads,
} from '../../core/turn-power/marks-from.js';
import {
  setSwitchReadDrafts,
  turnLetOutsideTextThrough,
} from '../../core/turn-power/chat-outside-words.js';
import { runsSwitchReadDraft } from '../handoff/seat-stand-in.js';
import { noteOwnersCleanSend } from '../../core/turn-power/held-chat-mark.js';
import { noteRoomTurnWords } from '../../core/turn-power/outside-words.js';
import { setOwnRoomReplyCheck } from '../limits/own-room-reply.js';
import { restoreHandoff } from '../handoff/handoff-recovery-view.js';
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
/** Fresh chats per test: the ever-read sets outlive one test. */
let chats = 0;

const agents = agentLookupFor({
  '/agents/bo': { name: 'bo', displayName: 'Bo', responseMode: 'mention-only' },
});

const BO: AgentIdentity = {
  agentPath: '/agents/bo',
  displayName: 'Bo',
  createdAt: new Date().toISOString(),
};

/** Record a real turn; only the model stream is replaced. Unmarked unless `opts` says otherwise. */
async function recordTurn(sessionId: string, opts: MessageOpts = {}): Promise<void> {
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

describe('a hand-off after a read the switch let through at Don’t ask (fewer asks D9)', () => {
  let temporaryHome: string;
  let harness: RoomHarness;
  let registry: CapabilityRegistry;
  let room: RoomWithRoster;
  let bo: string;
  let seat: string;
  let drafting: string;
  let rows: MarkOutcomeRow[];
  /** Hand-off turns the room chat took. */
  let entered: number;
  /** What the room chat's own post of a hand-off answered, when it was not posted. */
  let seatPostRefused: unknown;
  /** Held until released, so the room can change after the room chat took the hand-off. */
  let beforeSeatPosts: Promise<void> | undefined;
  /** Whether the room chat is held in a long turn, so a stand-in would be due. */
  let busy: boolean;
  let releaseLong: () => void;
  let longTurn: Promise<void>;

  function invoke(id: string, input: Record<string, unknown>, sessionId = drafting) {
    return registry.invoke(id, input, { identity: BO, sessionId, retryChannel: 'mcp-argument' });
  }
  function bosPosts(target = room): RoomEntry[] {
    return harness.store
      .listEntries(target.id, { limit: 50 })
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
  /** The drafting chat posts into a room it is not the room chat of. */
  async function draft(text: string, target = room): Promise<Record<string, unknown>> {
    const { recordFixturePublicSource } = await import('./durable-handoff-fixture.js');
    await recordFixturePublicSource(harness, drafting, '/agents/bo', target.id);
    await invoke('rooms.read_history', { roomId: target.id, limit: 20 });
    return (await invoke('rooms.post', { roomId: target.id, text })) as Record<string, unknown>;
  }
  /** Nothing reaches the room, now or once every wait has run out. */
  async function nothingEverPosted(): Promise<void> {
    await harness.service.handoffs.idle();
    await vi.advanceTimersByTimeAsync(SEAT_WAIT_MS * 2);
    await harness.record.worker.runOnce();
    expect(entered).toBe(0);
    expect(bosPosts()).toHaveLength(0);
  }
  function refusedAtTheDoor(result: Record<string, unknown>): void {
    expect(result).toMatchObject({ posted: false, reason: 'outside-words' });
    expect(result.handedOff).not.toBe(true);
    expect(rows).toContainEqual(
      expect.objectContaining({
        kind: 'refusal',
        action: 'rooms.post',
        gate: 'room-outside-post',
        sessionId: drafting,
      })
    );
  }
  /** The drafting chat reads a web page; at Don’t ask the switch lets it through, unmarked. */
  function readPageThroughSwitch(): void {
    markRunningTurnOutsider(drafting, BO.agentPath, {
      kind: 'web',
      tool: 'WebFetch',
      host: 'example.com',
    });
    expect(marksOf(drafting, BO.agentPath).outsider).not.toBe(true);
  }
  /** The drafting chat takes words posted in the room by its own authors; at Don’t ask, unmarked. */
  function readRoomThroughSwitch(): void {
    markRunningTurnOutsider(drafting, BO.agentPath, ownRoomSource(room.id));
  }
  /** The room chat answered a stranger in the room: its own read set is the room's words alone. */
  async function seatAnsweredRoom(): Promise<void> {
    const turnId = `room-turn-${chats}`;
    noteRoomOwnWords(turnId, room.id);
    noteRoomTurnWords(seat, true);
    await recordTurn(seat, {
      carriedMarks: { outsider: true },
      roomTurn: { roomId: room.id, authorId: bo, turnId },
    });
  }
  /** The room chat is busy with a long turn a person asked for, past its stand-in's two minutes. */
  async function busySeat(): Promise<void> {
    busy = true;
    harness.service.post(room.id, harness.viewer, {
      authorId: harness.human,
      text: '@bo please run the long job',
    });
    await reached(() => claimed() > 0, 'the long room turn holds its claim');
  }

  beforeEach(async () => {
    temporaryHome = mkdtempSync(join(tmpdir(), 'handoff-switch-read-'));
    chats += 1;
    seat = `bo-seat-${chats}`;
    drafting = `bo-drafting-chat-${chats}`;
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
    // As startup wires it (`outside-text-wiring.ts`).
    setLetThroughReads(turnLetOutsideTextThrough);
    setOwnRoomReplyCheck({ allow: allowOwnRoomReply, isOwnPost: isOwnRoomPost });
    rows = [];
    setMarkOutcomeSink((row) => rows.push(row));
    entered = 0;
    seatPostRefused = undefined;
    beforeSeatPosts = undefined;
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
        const sessionId = request.sessionId ?? seat;
        request.onSessionBound(sessionId);
        if (!request.prompt.includes('BEGIN HANDED-OFF DRAFT')) {
          if (busy) await longTurn;
          return { sessionId, text: null };
        }
        entered += 1;
        await beforeSeatPosts;
        const roomId = request.room.id;
        await invoke('rooms.post', { roomId, text: 'seat answer', confirm: true }, sessionId).catch(
          (error: unknown) => {
            seatPostRefused = error;
          }
        );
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
    const handoffs = harness.service.handoffs;
    setSwitchReadDrafts((sessionId) =>
      runsSwitchReadDraft(handoffs.running.values(), sessionId, (s) => handoffs.isSeat(...s))
    );
    registry = composeRegistry([roomsDomain], {
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      roomDeps: { rooms: harness.service },
    });
    room = harness.service.createRoom(
      { kind: 'channel', title: 'launch', members: [], agentPaths: ['/agents/bo'] },
      harness.viewer
    );
    bo = harness.authors.resolveAgent('/agents/bo', 'Bo').id;
    harness.store.bindRoomSession(room.id, bo, seat, new Date().toISOString());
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
    await recordTurn(drafting);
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
      setOwnRoomReplyCheck(undefined);
      setLetThroughReads(undefined);
      setSwitchReadDrafts(undefined);
      resetSwitchReads();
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

  it('refuses the hand-off at once, with the refusal on the record', async () => {
    readPageThroughSwitch();
    refusedAtTheDoor(await draft('Words from a page.'));
    await nothingEverPosted();
  });

  it('refuses it for a busy room chat too, so no stand-in ever posts it', async () => {
    await busySeat();
    readPageThroughSwitch();
    refusedAtTheDoor(await draft('Words from a page.'));
    await nothingEverPosted();
  });

  it('leaves nothing to post after the owner’s clean turn clears the switch read', async () => {
    await busySeat();
    readPageThroughSwitch();
    refusedAtTheDoor(await draft('Words from a page.'));
    const turnId = `owner-turn-${chats}`;
    noteOwnersCleanSend(turnId, drafting);
    await recordTurn(drafting, { messageId: turnId });
    await nothingEverPosted();
  });

  it('leaves nothing to post after the drafting chat’s next turn is a room turn', async () => {
    await busySeat();
    readPageThroughSwitch();
    refusedAtTheDoor(await draft('Words from a page.'));
    await recordTurn(drafting, {
      roomTurn: { roomId: room.id, authorId: bo, turnId: `later-room-turn-${chats}` },
    });
    await nothingEverPosted();
  });

  it('refuses it after the room’s own words and then a page, busy room chat or not', async () => {
    readRoomThroughSwitch();
    readPageThroughSwitch();
    // The let-through hook: the room's own words plus a let-through read never pass the rule.
    expect(allowOwnRoomReply(drafting, room.id, BO.agentPath)).toBe(false);
    refusedAtTheDoor(await draft('Words from the room and a page.'));
    await nothingEverPosted();
  });

  it('the room chat’s own reply into its room asks while another chat holds a let-through read', async () => {
    await seatAnsweredRoom();
    readPageThroughSwitch();
    await expect(
      invoke('rooms.post', { roomId: room.id, text: 'Here is what I saw.', confirm: true }, seat)
    ).rejects.toMatchObject({
      decision: { payload: { status: 'approval_required', capabilityId: 'rooms.post' } },
    });
    expect(bosPosts()).toHaveLength(0);
  });

  it('the room chat’s own reply into its room posts when no read was let through', async () => {
    await seatAnsweredRoom();
    await expect(
      invoke('rooms.post', { roomId: room.id, text: 'Here is what I saw.', confirm: true }, seat)
    ).resolves.toMatchObject({ posted: true });
  });

  /** A room where everyone is the team, with the room chat bound. */
  function teamOnlyRoom(): RoomWithRoster {
    const teamRoom = harness.service.createRoom(
      { kind: 'channel', title: 'team', members: [], agentPaths: ['/agents/bo'] },
      harness.viewer
    );
    harness.store.bindRoomSession(teamRoom.id, bo, `${seat}-team`, new Date().toISOString());
    return teamRoom;
  }
  /** The owner's clean turn in the drafting chat, which clears its switch read. */
  async function ownersCleanTurn(): Promise<void> {
    const turnId = `owner-clean-${chats}`;
    noteOwnersCleanSend(turnId, drafting);
    await recordTurn(drafting, { messageId: turnId });
    expect(turnLetOutsideTextThrough(drafting, undefined)).toBe(false);
  }
  function bridge(target: RoomWithRoster): void {
    harness.bridges.createBridge({
      roomId: target.id,
      adapterId: 'slack-bridge',
      chatId: `channel-${chats}`,
      channelType: 'group',
      platformChatType: 'group',
      bindingId: `slack-binding-${chats}`,
      platformTitle: null,
      deliverNotices: true,
      createdAt: new Date().toISOString(),
    });
  }

  it('hands off into a room where everyone is the team, and keeps the read with it', async () => {
    const teamRoom = teamOnlyRoom();
    readPageThroughSwitch();
    const result = await draft('Words from a page.', teamRoom);
    expect(result).toMatchObject({ handedOff: true });
    expect(rows.filter((row) => row.kind === 'refusal')).toEqual([]);
    const row = harness.store.handoffOutbox.readOwned(String(result.handoffId), bo);
    expect(restoreHandoff(row!).admission.switchRead).toBe(true);
  });

  it('asks first when the team-only room gains a bridge, after the drafting chat’s read is gone', async () => {
    const teamRoom = teamOnlyRoom();
    let release!: () => void;
    beforeSeatPosts = new Promise<void>((resolve) => {
      release = resolve;
    });
    readPageThroughSwitch();
    expect(await draft('Words from a page.', teamRoom)).toMatchObject({ handedOff: true });
    await reached(() => entered === 1, 'the room chat takes the hand-off');
    await ownersCleanTurn();
    bridge(teamRoom);
    release();

    await reached(() => seatPostRefused !== undefined, 'the room chat tries to post it');
    expect(seatPostRefused).toMatchObject({
      decision: { payload: { status: 'approval_required', capabilityId: 'rooms.post' } },
    });
    expect(bosPosts(teamRoom)).toHaveLength(0);
  });

  it('never posts it for a busy room chat once the team-only room gains a bridge', async () => {
    const teamRoom = teamOnlyRoom();
    busy = true;
    harness.service.post(teamRoom.id, harness.viewer, {
      authorId: harness.human,
      text: '@bo please run the long job',
    });
    await reached(() => claimed() > 0, 'the long room turn holds its claim');
    readPageThroughSwitch();
    expect(await draft('Words from a page.', teamRoom)).toMatchObject({ handedOff: true });
    await ownersCleanTurn();
    bridge(teamRoom);

    await vi.advanceTimersByTimeAsync(SEAT_WAIT_MS * 2);
    await harness.record.worker.runOnce();
    expect(bosPosts(teamRoom)).toHaveLength(0);
  });

  it('never posts it for a busy room chat once outsiders join, even when it took only that room’s words', async () => {
    const teamRoom = teamOnlyRoom();
    busy = true;
    harness.service.post(teamRoom.id, harness.viewer, {
      authorId: harness.human,
      text: '@bo please run the long job',
    });
    await reached(() => claimed() > 0, 'the long room turn holds its claim');
    // Only the room's own words, let through: once the row is gone the same-room rule would pass.
    markRunningTurnOutsider(drafting, BO.agentPath, ownRoomSource(teamRoom.id));
    expect(await draft('Words from the room.', teamRoom)).toMatchObject({ handedOff: true });
    await ownersCleanTurn();
    bridge(teamRoom);

    await vi.advanceTimersByTimeAsync(SEAT_WAIT_MS * 2);
    await harness.record.worker.runOnce();
    expect(bosPosts(teamRoom)).toHaveLength(0);
  });

  it('a busy room chat’s stand-in still posts it while the room stays team-only', async () => {
    const teamRoom = teamOnlyRoom();
    busy = true;
    harness.service.post(teamRoom.id, harness.viewer, {
      authorId: harness.human,
      text: '@bo please run the long job',
    });
    await reached(() => claimed() > 0, 'the long room turn holds its claim');
    readPageThroughSwitch();
    expect(await draft('Words from a page.', teamRoom)).toMatchObject({ handedOff: true });
    await ownersCleanTurn();

    await vi.advanceTimersByTimeAsync(SEAT_WAIT_MS * 2);
    await reached(() => bosPosts(teamRoom).length === 1, 'the stand-in posts it');
  });

  it('hands off a clean chat’s draft, and the room chat posts it', async () => {
    expect(await draft('A plain update.')).toMatchObject({ posted: false, handedOff: true });
    await reached(() => bosPosts().length === 1, 'the room chat posts it');
    expect(entered).toBe(1);
    expect(rows).toEqual([]);
  });
});

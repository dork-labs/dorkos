/**
 * A draft from a marked chat, in a room where everyone is the team, gets the same two-minute
 * stand-in post an unmarked one does (spec `fewer-asks` §8.1). A room with anyone outside the team
 * keeps today's hand-off: no stand-in, and the refusal is on the record (§10 item 7). Driven
 * through the real registry, service, dispatcher and durable outbox, like
 * `handoff-busy-seat.test.ts`; only the turn runner and the owner-made answer stand in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RoomEntry, RoomWithRoster } from '@dorkos/shared/room-schemas';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { mockInterruptReceipt } from '@dorkos/test-utils';
import {
  addEverOutside,
  setEverOutsideDb,
} from '../../core/turn-power/mark-record/ever-outside.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../core/capabilities/permission-enforcement.js';
import { composeRegistry, type CapabilityRegistry } from '../../core/capabilities/index.js';
import type { AgentIdentity } from '../../core/agent-identity/index.js';
import {
  setMarkOutcomeSink,
  type MarkOutcomeRow,
} from '../../core/turn-power/mark-record/mark-outcomes.js';
import { noteRoomOwnWords, recordTurnLevels } from '../../core/turn-power/turn-levels.js';
import { noteReadMark } from '../../core/turn-power/live-outsider-turns.js';
import { allowOwnRoomReply } from '../../core/turn-power/marks-from.js';
import { setOwnRoomReplyCheck } from '../limits/own-room-reply.js';
import { noteRoomTurnWords } from '../../core/turn-power/outside-words.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../runtimes/claude-code/runtime-constants.js';
import { mintWireComputerProof } from '../../core/capabilities/wire/wire-proof.js';
import { handComputerRecordRule } from '../../core/capabilities/wire/wire-table.js';
import { runAsMarkedCall } from '../../core/turn-power/running-turn-marks.js';
import { writesComputerRecord } from '../../space-computers/index.js';
import { primaryOf } from '../../session/resolution/session-key-registry.js';
import { roomsDomain } from '../room-capabilities.js';
import { resetFreshnessForTests } from '../messages/room-freshness.js';
import {
  agentLookupFor,
  createRoomHarness,
  roomVoice,
  type RoomHarness,
  type ScriptedTurnRunner,
} from './room-test-harness.js';

// As startup does: the record's own rule for the wire table's first row.
handComputerRecordRule(writesComputerRecord);

const SEAT_WAIT_MS = 2 * 60_000;
const MARKED_CHAT = 'bo-marked-chat';

const agents = agentLookupFor({
  '/agents/bo': { name: 'bo', displayName: 'Bo', responseMode: 'mention-only' },
  '/agents/ana': { name: 'ana', displayName: 'Ana', responseMode: 'mention-only' },
});

const BO: AgentIdentity = {
  agentPath: '/agents/bo',
  displayName: 'Bo',
  createdAt: new Date().toISOString(),
};

/** A linked computer's proof, by whether the space's owner linked it. */
const computer = (ownerLinked: boolean) =>
  mintWireComputerProof({
    hostId: 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01',
    bootId: '01KJXYKJYW4N8QGQ5W4GB6YB01',
    ownerLinked,
  });

/** Record a real marked turn for the drafting chat; only the model stream is replaced. */
async function recordMarkedTurn(sessionId: string, more: MessageOpts = {}): Promise<void> {
  const opts: MessageOpts = { carriedMarks: { outsider: true }, ...more };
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
  for await (const _event of runtime.sendMessage(sessionId, 'draft', opts)) {
    /* drain */
  }
}

describe('a marked draft in a team-only room (fewer asks §8.1)', () => {
  let temporaryHome: string;
  let harness: RoomHarness;
  let registry: CapabilityRegistry;
  let room: RoomWithRoster;
  let bo: string;
  /** Agents the owner made, by agent id; everyone else is outside the team. */
  let ownerMade: Set<string>;
  /** Whether the owner-made answer cannot be read. */
  let ownerMadeBroken: boolean;
  /** Whether the room reads as a copy of a shared space's channel. */
  let mirrored: boolean;
  let rows: MarkOutcomeRow[];
  /** Hand-off turns the room chat took, by their prompt. */
  let entered: string[];
  /** Whether the room chat answers a hand-off without posting it. */
  let decline: boolean;
  let releaseLong: () => void;
  let longTurn: Promise<void>;

  function invoke(id: string, input: Record<string, unknown>, sessionId = MARKED_CHAT) {
    return registry.invoke(id, input, { identity: BO, sessionId, retryChannel: 'mcp-argument' });
  }
  async function handOff(text: string): Promise<{ id: string; instruction: string }> {
    const { recordFixturePublicSource } = await import('./durable-handoff-fixture.js');
    await recordFixturePublicSource(harness, MARKED_CHAT, '/agents/bo', room.id);
    const result = (await invoke('rooms.post', { roomId: room.id, text })) as {
      handoffId?: string;
      instruction?: string;
    };
    expect(result).toMatchObject({ posted: false, handedOff: true });
    return { id: result.handoffId!, instruction: result.instruction ?? '' };
  }
  function statusOf(id: string) {
    return invoke('rooms.handoff_status', { handoffId: id }) as Promise<{
      status: string;
      reason?: string;
    }>;
  }
  function bosPosts(): RoomEntry[] {
    return harness.store
      .listEntries(room.id, { limit: 50 })
      .filter((entry) => entry.kind === 'post' && entry.authorId === bo);
  }
  function refusals(gate: string): MarkOutcomeRow[] {
    return rows.filter((row) => row.kind === 'refusal' && row.gate === gate);
  }
  function joinRoom(authorId: string): void {
    harness.store.addMember({
      roomId: room.id,
      authorId,
      responseMode: 'mention-only',
      joinedAt: new Date().toISOString(),
    });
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
  /** Bo's room chat is busy with a long turn a person asked for, and the marked chat read the room. */
  async function busySeatAndReadRoom(): Promise<void> {
    harness.service.post(room.id, harness.viewer, {
      authorId: harness.human,
      text: '@bo please run the long job',
    });
    await reached(() => claimed() > 0, 'the long room turn holds its claim');
    await invoke('rooms.read_history', { roomId: room.id, limit: 20 });
  }

  beforeEach(async () => {
    temporaryHome = mkdtempSync(join(tmpdir(), 'handoff-team-only-'));
    vi.stubEnv('DORK_HOME', temporaryHome);
    initPermissionGate({
      readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
      readAgentPermissions: async () => undefined,
    });
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date('2026-11-25T09:00:00.000Z'));
    resetFreshnessForTests();
    ownerMade = new Set(['/agents/bo', '/agents/ana']);
    ownerMadeBroken = false;
    mirrored = false;
    rows = [];
    setMarkOutcomeSink((row) => rows.push(row));
    entered = [];
    decline = false;
    longTurn = new Promise<void>((resolve) => {
      releaseLong = resolve;
    });
    const runner: ScriptedTurnRunner = {
      turns: [],
      interrupted: [],
      ...roomVoice(),
      interrupt: () => Promise.resolve(mockInterruptReceipt('not-running')),
      async run(request) {
        const sessionId = request.sessionId ?? 'bo-seat';
        request.onSessionBound(sessionId);
        if (!request.prompt.includes('BEGIN HANDED-OFF DRAFT')) {
          await longTurn;
          return { sessionId, text: null };
        }
        entered.push(request.prompt);
        if (decline) return { sessionId, text: 'Not posting this one.' };
        await invoke(
          'rooms.post',
          { roomId: room.id, text: 'seat answer', confirm: true },
          sessionId
        );
        return { sessionId, text: null };
      },
    };
    harness = createRoomHarness({
      agents,
      runner,
      operatorName: () => 'Casey',
      isOwnerMadeAgent: (agentId) => {
        if (ownerMadeBroken) throw new Error('the owner-made record could not be read');
        return ownerMade.has(agentId);
      },
      mirrorAccess: {
        canRead: () => (mirrored ? true : null),
        hasMirrors: () => mirrored,
        isRevokedMirrorOf: () => false,
      },
    });
    harness.service.handoffs.initializeDurable(() => {});
    registry = composeRegistry([roomsDomain], {
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      roomDeps: { rooms: harness.service },
    });
    room = harness.service.createRoom(
      { kind: 'channel', title: 'launch', members: [], agentPaths: ['/agents/bo', '/agents/ana'] },
      harness.viewer
    );
    bo = harness.authors.resolveAgent('/agents/bo', 'Bo').id;
    harness.store.bindRoomSession(room.id, bo, 'bo-seat', new Date().toISOString());
    await recordMarkedTurn(MARKED_CHAT);
  });

  afterEach(async () => {
    releaseLong();
    try {
      await vi.advanceTimersByTimeAsync(0);
      await harness.service.triggersIdle();
      await harness.service.handoffs.idle();
    } finally {
      setMarkOutcomeSink(undefined);
      vi.useRealTimers();
      vi.restoreAllMocks();
      resetPermissionGate();
      vi.unstubAllEnvs();
      harness.db.$client.close();
      rmSync(temporaryHome, { recursive: true, force: true });
    }
  });

  it('posts it for a busy room chat within two minutes, with no refusal on the record', async () => {
    await busySeatAndReadRoom();
    const { id, instruction } = await handOff('The release notes are ready.');
    expect(instruction).toContain('DorkOS posts your draft for it as written');
    expect(instruction).not.toContain('outside your team');

    await vi.advanceTimersByTimeAsync(SEAT_WAIT_MS);
    await reached(() => bosPosts().length === 1, 'the draft is posted');
    expect(bosPosts()[0]!.body.text).toBe('The release notes are ready.');
    expect(await statusOf(id)).toMatchObject({ status: 'posted' });
    expect(refusals('room-stand-in')).toHaveLength(0);
  });

  it('keeps with the post it writes what the drafting chat’s saved record names', async () => {
    setEverOutsideDb(harness.db);
    try {
      const page = { kind: 'web' as const, host: 'example.com' };
      addEverOutside(MARKED_CHAT, [page]);
      await busySeatAndReadRoom();
      await handOff('The release notes are ready.');
      await vi.advanceTimersByTimeAsync(SEAT_WAIT_MS);
      await reached(() => bosPosts().length === 1, 'the draft is posted');
      const { ever } = harness.db.$client
        .prepare('SELECT writer_ever_outside AS ever FROM room_entries WHERE id = ?')
        .get(bosPosts()[0]!.id) as { ever: string };
      expect(JSON.parse(ever)).toContainEqual(page);
    } finally {
      setEverOutsideDb(undefined);
    }
  });

  const outsiders: Array<[string, () => void]> = [
    [
      'a guest',
      () =>
        joinRoom(
          harness.authors.resolve({
            kind: 'human',
            naturalKey: 'user:guest-account',
            displayName: 'Taylor',
          }).id
        ),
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
    ['an agent the owner did not make', () => ownerMade.delete('/agents/ana')],
    ['no readable owner-made answer', () => (ownerMadeBroken = true)],
    ['a drafting agent the owner did not make', () => ownerMade.delete('/agents/bo')],
    [
      'a member it cannot resolve',
      () =>
        joinRoom(
          harness.authors.resolve({
            kind: 'agent',
            naturalKey: '/agents/nobody-registered',
            displayName: 'Ghost',
          }).id
        ),
    ],
  ];

  for (const [who, addOutsider] of outsiders) {
    it(`keeps it with the room chat when the room has ${who}, and records why`, async () => {
      addOutsider();
      await busySeatAndReadRoom();
      const { id, instruction } = await handOff('Words a stranger asked for.');
      expect(instruction).toContain('This chat read words from outside your team');

      await vi.advanceTimersByTimeAsync(SEAT_WAIT_MS * 2);
      expect((await statusOf(id)).status).toBe('pending');
      expect(bosPosts()).toHaveLength(0);
      expect(refusals('room-stand-in')).toEqual([
        expect.objectContaining({ sessionId: MARKED_CHAT, outcome: 'rerouted' }),
      ]);
    });
  }

  describe('from an unmarked chat on a linked computer, in a room with a guest', () => {
    const CHAT = 'bo-clean-chat';

    /** Hand a draft off to the busy room chat from a linked computer, and wait past two minutes. */
    async function handOffFrom(ownerLinked: boolean): Promise<void> {
      await recordMarkedTurn(CHAT, { carriedMarks: undefined });
      joinRoom(
        harness.authors.resolve({
          kind: 'human',
          naturalKey: 'user:guest-account',
          displayName: 'Taylor',
        }).id
      );
      await busySeatAndReadRoom();
      await invoke('rooms.read_history', { roomId: room.id, limit: 20 }, CHAT);
      // A clean turn after the read, so the chat itself is unmarked when it posts.
      await recordMarkedTurn(CHAT, { carriedMarks: undefined });
      const { recordFixturePublicSource } = await import('./durable-handoff-fixture.js');
      await recordFixturePublicSource(harness, CHAT, '/agents/bo', room.id);
      const post = () =>
        registry.invoke(
          'rooms.post',
          { roomId: room.id, text: 'The long job is done.' },
          {
            identity: BO,
            sessionId: CHAT,
            retryChannel: 'mcp-argument',
            wireComputer: computer(ownerLinked),
          }
        );
      // As the tools server runs it (`wire-tools-server.ts`).
      const answer = ownerLinked
        ? await post()
        : await runAsMarkedCall({ sessionId: CHAT, agentPath: '/agents/bo', primaryOf }, post);
      expect(answer).toMatchObject({ posted: false, handedOff: true });
      await vi.advanceTimersByTimeAsync(SEAT_WAIT_MS + 1000);
      for (let i = 0; i < 200; i++) await vi.advanceTimersByTimeAsync(0);
    }

    it('keeps the draft with the room chat when someone else linked the computer', async () => {
      await handOffFrom(false);
      expect(bosPosts()).toHaveLength(0);
      expect(refusals('room-stand-in')).toEqual([
        expect.objectContaining({ sessionId: CHAT, outcome: 'rerouted' }),
      ]);
    });

    it('posts the draft after two minutes when the owner linked it', async () => {
      await handOffFrom(true);
      expect(bosPosts().map((entry) => entry.body.text)).toEqual(['The long job is done.']);
      expect(refusals('room-stand-in')).toHaveLength(0);
    });
  });

  it('keeps it with the room chat when the room turns out to be a shared space’s channel', async () => {
    await busySeatAndReadRoom();
    const { id } = await handOff('Posted into a space?');
    mirrored = true;
    await vi.advanceTimersByTimeAsync(SEAT_WAIT_MS * 2);
    expect(bosPosts()).toHaveLength(0);
    expect(await statusOf(id)).toMatchObject({ status: 'pending', waiting: 'outside_member' });
  });

  it('keeps a draft whose chat took this room’s words and read a page, in a shared space', async () => {
    // The drafting chat's turn started on this room's own words (§8.2.1), then read a page.
    const chat = 'bo-community-chat';
    setOwnRoomReplyCheck({ allow: allowOwnRoomReply, isOwnPost: () => false });
    noteRoomOwnWords('community-turn', room.id);
    noteRoomTurnWords(chat, true);
    await recordMarkedTurn(chat, {
      roomTurn: { roomId: room.id, authorId: bo, turnId: 'community-turn' },
    });
    noteReadMark(chat, '/agents/bo', { kind: 'web', host: 'example.test' });
    harness.service.post(room.id, harness.viewer, {
      authorId: harness.human,
      text: '@bo please run the long job',
    });
    await reached(() => claimed() > 0, 'the long room turn holds its claim');
    await invoke('rooms.read_history', { roomId: room.id, limit: 20 }, chat);
    const { recordFixturePublicSource } = await import('./durable-handoff-fixture.js');
    await recordFixturePublicSource(harness, chat, '/agents/bo', room.id);
    const result = await invoke('rooms.post', { roomId: room.id, text: 'From a page.' }, chat);
    expect(result).toMatchObject({ posted: false, handedOff: true });
    mirrored = true;

    await vi.advanceTimersByTimeAsync(SEAT_WAIT_MS * 2);
    expect(bosPosts()).toHaveLength(0);
    expect(refusals('room-stand-in')).toEqual([
      expect.objectContaining({ sessionId: chat, outcome: 'rerouted' }),
    ]);
    setOwnRoomReplyCheck(undefined);
  });

  it('decides when the stand-in is due: a guest who joins after the draft stops it', async () => {
    await busySeatAndReadRoom();
    const { id, instruction } = await handOff('Posted before the guest arrived?');
    // Team-only at acceptance: the stand-in was promised, and nothing was refused yet.
    expect(instruction).toContain('DorkOS posts your draft for it as written');
    expect(refusals('room-stand-in')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(SEAT_WAIT_MS / 2);
    joinRoom(
      harness.authors.resolve({
        kind: 'human',
        naturalKey: 'user:late-guest',
        displayName: 'Robin',
      }).id
    );

    await vi.advanceTimersByTimeAsync(SEAT_WAIT_MS * 2);
    expect(bosPosts()).toHaveLength(0);
    expect(await statusOf(id)).toMatchObject({ status: 'pending', waiting: 'outside_member' });
    expect(refusals('room-stand-in')).toEqual([
      expect.objectContaining({ sessionId: MARKED_CHAT, outcome: 'rerouted' }),
    ]);
  });

  it('tells the room chat the mark alone is no reason to decline, and never blames it', async () => {
    decline = true;
    await invoke('rooms.read_history', { roomId: room.id, limit: 20 });
    const { id } = await handOff('A plain update.');
    await harness.service.handoffs.idle();

    expect(entered).toHaveLength(1);
    expect(entered[0]).toContain('Everyone in #launch is your team');
    const status = await statusOf(id);
    expect(status.status).toBe('declined');
    expect(status.reason).not.toContain('outside your team');
    expect(refusals('room-seat-decline')).toHaveLength(0);
  });

  it('still records a decline as outside words in a room with a guest', async () => {
    decline = true;
    joinRoom(
      harness.authors.resolve({ kind: 'human', naturalKey: 'user:guest', displayName: 'Sam' }).id
    );
    await invoke('rooms.read_history', { roomId: room.id, limit: 20 });
    const { id } = await handOff('A plain update.');
    await harness.service.handoffs.idle();

    expect(entered[0]).not.toContain('is your team');
    expect((await statusOf(id)).reason).toContain('outside your team');
    expect(refusals('room-seat-decline')).toHaveLength(1);
  });
});

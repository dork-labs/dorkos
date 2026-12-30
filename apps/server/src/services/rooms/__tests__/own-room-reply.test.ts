/**
 * The same-room reply rule (spec `fewer-asks` §8.2.1, Security's and the PM's ruling on the #5995
 * re-land): a community member @mentions an agent in a shared space's room, and the agent's reply
 * into that same room posts without a card, with an `own-room-reply` row on the record. Any other
 * source, another room, or a start nothing explains keeps the card. Driven through the real level
 * seam, registry, permission gate and tier gate; only the turn runner and the model stand in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RoomWithRoster } from '@dorkos/shared/room-schemas';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { mockInterruptReceipt } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import { sessionMetadata, type Db } from '@dorkos/db';
import { setContinuationHoldDb } from '../../core/turn-power/continuation-hold.js';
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
import { eventFanOut } from '../../core/event-fan-out.js';
import type { AgentIdentity } from '../../core/agent-identity/index.js';
import {
  setTurnMarkedSink,
  type TurnMarkedRow,
} from '../../core/turn-power/mark-record/mark-record.js';
import { noteReadMark, resetLiveOutsiderTurns } from '../../core/turn-power/live-outsider-turns.js';
import { resetCarriedSources } from '../../core/turn-power/carried-sources.js';
import {
  isOwnRoomPost,
  resetOwnRoomWords,
} from '../../core/turn-power/mark-record/own-room-words.js';
import { allowOwnRoomReply } from '../../core/turn-power/marks-from.js';
import { carrySessionMarks } from '../../core/turn-power/seat-marks.js';
import { noteOwnersCleanSend } from '../../core/turn-power/held-chat-mark.js';
import { setOwnRoomReplyCheck } from '../limits/own-room-reply.js';
import { noteRoomOwnWords, recordTurnLevels } from '../../core/turn-power/turn-levels.js';
import { noteRoomTurnWords, setOutsideWordsDb } from '../../core/turn-power/outside-words.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../runtimes/claude-code/runtime-constants.js';
import { mintWireComputerProof } from '../../core/capabilities/wire/wire-proof.js';
import { handComputerRecordRule } from '../../core/capabilities/wire/wire-table.js';
import { runAsMarkedCall } from '../../core/turn-power/running-turn-marks.js';
import { writesComputerRecord } from '../../space-computers/index.js';
import { primaryOf } from '../../session/resolution/session-key-registry.js';
import { roomsDomain } from '../room-capabilities.js';
import { resetFreshnessForTests } from '../messages/room-freshness.js';
import { LocalRoomAttachmentStore } from '../attachments/local-room-attachment-store.js';
import { setRoomAttachmentStores } from '../attachments/attachment-stores.js';
import { roomWorktreeSlug } from '../../core/room-worktree-name/room-worktree-name.js';
import { PROJECTED_ATTACHMENTS_ROOT } from '@dorkos/shared/room-attachment-paths';
import { registerClaudeCodeFacts } from '../../../startup/register-claude-code-facts.js';
import { initConfigManager } from '../../core/config-manager.js';
import { initBoundary } from '../../../lib/boundary.js';

// What startup registers: unregistered, the protected-path policy refuses every path (DOR-4928).
registerClaudeCodeFacts();
// As startup does: the record's own rule for the wire table's first row.
handComputerRecordRule(writesComputerRecord);
import {
  agentLookupFor,
  createRoomHarness,
  roomVoice,
  type RoomHarness,
  type ScriptedTurnRunner,
} from './room-test-harness.js';

const agents = agentLookupFor({
  '/agents/bo': { name: 'bo', displayName: 'Bo', responseMode: 'mention-only' },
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

/** A fresh seat chat per test: the ever-read sets outlive one test. */
let seats = 0;

describe("a community room turn's reply into its own room (fewer asks §8.2.1)", () => {
  let temporaryHome: string;
  let harness: RoomHarness;
  let registry: CapabilityRegistry;
  let room: RoomWithRoster;
  let otherRoom: RoomWithRoster;
  let bo: string;
  let seat: string;
  let marked: TurnMarkedRow[];

  /**
   * Run a real marked room turn on the seat, started by a community member's words in `roomId`;
   * with `ownWords`, the runner found every outside word it was shown to be that room's own.
   */
  async function communityTurn(roomId: string | null, ownWords: boolean): Promise<void> {
    const turnId = `room-turn-${seats}-${roomId}`;
    if (roomId !== null && ownWords) noteRoomOwnWords(turnId, roomId);
    noteRoomTurnWords(seat, roomId !== null);
    // `null`: the owner's own clean turn on the chat, which clears its level and read mark.
    if (roomId === null) noteOwnersCleanSend(turnId, seat);
    const opts: MessageOpts =
      roomId === null
        ? { messageId: turnId }
        : { carriedMarks: { outsider: true }, roomTurn: { roomId, authorId: bo, turnId } };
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
    for await (const _event of runtime.sendMessage(seat, '@bo what did you see?', opts)) {
      /* drain */
    }
  }

  const postInto = (target: RoomWithRoster) =>
    registry.invoke(
      'rooms.post',
      { roomId: target.id, text: 'Here is what I saw.', confirm: true },
      { identity: BO, sessionId: seat, retryChannel: 'mcp-argument' }
    );
  const postsIn = (target: RoomWithRoster) =>
    harness.store.listEntries(target.id, { limit: 50 }).filter((entry) => entry.kind === 'post');
  const ownRoomRows = () => marked.filter((row) => row.markSource.effect === 'own-room-reply');

  beforeEach(() => {
    temporaryHome = mkdtempSync(join(tmpdir(), 'community-own-reply-'));
    vi.stubEnv('DORK_HOME', temporaryHome);
    vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
    initPermissionGate({
      readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
      readAgentPermissions: async () => undefined,
    });
    initCapabilityTierGate({ approvals: new ApprovalService(createTestDb()) });
    resetFreshnessForTests();
    marked = [];
    // As startup wires it (`outside-text-wiring.ts`).
    setOwnRoomReplyCheck({ allow: allowOwnRoomReply, isOwnPost: isOwnRoomPost });
    setTurnMarkedSink((row) => {
      marked.push(row);
      return `row-${marked.length}`;
    });
    seats += 1;
    seat = `bo-community-seat-${seats}`;
    const runner: ScriptedTurnRunner = {
      turns: [],
      interrupted: [],
      ...roomVoice(),
      interrupt: () => Promise.resolve(mockInterruptReceipt('not-running')),
      async run(request) {
        const sessionId = request.sessionId ?? seat;
        request.onSessionBound(sessionId);
        return { sessionId, text: null };
      },
    };
    harness = createRoomHarness({
      agents,
      runner,
      operatorName: () => 'Casey',
      isOwnerMadeAgent: () => true,
      // Both rooms are copies of a shared space's channels: never team-only.
      mirrorAccess: {
        canRead: () => true,
        hasMirrors: () => true,
        isRevokedMirrorOf: () => false,
      },
    });
    registry = composeRegistry([roomsDomain], {
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      roomDeps: { rooms: harness.service },
    });
    const create = (title: string) =>
      harness.service.createRoom(
        { kind: 'channel', title, members: [], agentPaths: ['/agents/bo'] },
        harness.viewer
      );
    room = create('community');
    otherRoom = create('community-two');
    bo = harness.authors.resolveAgent('/agents/bo', 'Bo').id;
    // The seat is the agent's chat in both rooms, so a post into either is its own, never handed off.
    harness.store.bindRoomSession(room.id, bo, seat, new Date().toISOString());
    harness.store.bindRoomSession(otherRoom.id, bo, seat, new Date().toISOString());
  });

  afterEach(async () => {
    try {
      await harness.service.triggersIdle();
    } finally {
      setTurnMarkedSink(undefined);
      setOwnRoomReplyCheck(undefined);
      resetCapabilityTierGate();
      resetPermissionGate();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      harness.db.$client.close();
      rmSync(temporaryHome, { recursive: true, force: true });
    }
  });

  it('posts a reply into the room whose words started the turn, and records why', async () => {
    await communityTurn(room.id, true);
    await expect(postInto(room)).resolves.toMatchObject({ posted: true });
    expect(postsIn(room)).toHaveLength(1);
    expect(ownRoomRows()).toEqual([
      expect.objectContaining({
        sessionId: seat,
        agentPath: '/agents/bo',
        markSource: expect.objectContaining({ kind: 'room', effect: 'own-room-reply' }),
      }),
    ]);
  });

  describe('from a linked computer', () => {
    const postFrom = (ownerLinked: boolean) =>
      registry.invoke(
        'rooms.post',
        { roomId: room.id, text: 'Here is what I saw.', confirm: true },
        {
          identity: BO,
          sessionId: seat,
          retryChannel: 'mcp-argument',
          wireComputer: computer(ownerLinked),
        }
      );

    it('asks when someone else linked it: its call is decided as a marked turn’s', async () => {
      await communityTurn(room.id, true);
      // As the tools server runs it (`wire-tools-server.ts`).
      const reply = runAsMarkedCall({ sessionId: seat, agentPath: '/agents/bo', primaryOf }, () =>
        postFrom(false)
      );
      await expect(reply).rejects.toMatchObject({
        decision: { payload: { status: 'approval_required', capabilityId: 'rooms.post' } },
      });
      expect(postsIn(room)).toHaveLength(0);
      expect(ownRoomRows()).toEqual([]);
    });

    it('posts the reply when the owner linked it', async () => {
      await communityTurn(room.id, true);
      await expect(postFrom(true)).resolves.toMatchObject({ posted: true });
      expect(postsIn(room)).toHaveLength(1);
    });
  });

  it('asks before a post into another room, even with the same members', async () => {
    await communityTurn(room.id, true);
    await expect(postInto(otherRoom)).rejects.toMatchObject({
      decision: { payload: { status: 'approval_required', capabilityId: 'rooms.post' } },
    });
    expect(postsIn(otherRoom)).toHaveLength(0);
    expect(ownRoomRows()).toEqual([]);
  });

  it('asks when the turn also read a page', async () => {
    await communityTurn(room.id, true);
    noteReadMark(seat, '/agents/bo', { kind: 'web', host: 'example.test' });
    await expect(postInto(room)).rejects.toMatchObject({
      decision: { payload: { status: 'approval_required' } },
    });
    expect(postsIn(room)).toHaveLength(0);
    expect(ownRoomRows()).toEqual([]);
  });

  it('asks when it read room messages through a tool, which names no room', async () => {
    await communityTurn(room.id, true);
    noteReadMark(seat, '/agents/bo', { kind: 'room', tool: 'rooms.read_history' });
    await expect(postInto(room)).rejects.toMatchObject({
      decision: { payload: { status: 'approval_required' } },
    });
  });

  describe('with files', () => {
    let home: string;
    let cwd: string;

    /** Post into R as the seat, standing in Bo's home, attaching `files`. */
    const postWith = (files: string[]) =>
      registry.invoke(
        'rooms.post',
        { roomId: room.id, text: 'Here is what I saw.', confirm: true, attachments: files },
        { identity: BO, sessionId: seat, cwd, retryChannel: 'mcp-argument' } as Parameters<
          CapabilityRegistry['invoke']
        >[2]
      );

    beforeEach(async () => {
      setRoomAttachmentStores({
        attachments: new LocalRoomAttachmentStore(join(temporaryHome, 'bytes')),
        rows: harness.attachments,
      });
      initConfigManager(temporaryHome);
      home = realpathSync(temporaryHome);
      await initBoundary(home);
      cwd = join(home, 'bo-home');
      mkdirSync(cwd, { recursive: true });
      await communityTurn(room.id, true);
    });

    it('posts a file from the agent’s own folder, and records it once it lands', async () => {
      writeFileSync(join(cwd, 'notes.txt'), 'what I saw');
      await expect(postWith(['notes.txt'])).resolves.toMatchObject({ posted: true });
      expect(postsIn(room)).toHaveLength(1);
      expect(ownRoomRows()).toHaveLength(1);
    });

    it('asks before attaching another room’s file projected into the agent’s folder', async () => {
      // Every room's attachments land in one folder of the agent's own, not split by room.
      const projected = join(cwd, PROJECTED_ATTACHMENTS_ROOT, 'entry-from-r2');
      mkdirSync(projected, { recursive: true });
      writeFileSync(join(projected, 'plan.txt'), 'the other room’s plan');
      await expect(postWith([join(projected, 'plan.txt')])).rejects.toMatchObject({
        decision: { payload: { status: 'approval_required' } },
      });
      expect(postsIn(room)).toHaveLength(0);
      expect(ownRoomRows()).toEqual([]);
    });

    it('asks before attaching a file from its copy of another room’s files', async () => {
      const otherCopy = join(
        home,
        'rooms',
        otherRoom.id,
        'worktrees',
        roomWorktreeSlug('Bo', '/agents/bo')
      );
      mkdirSync(otherCopy, { recursive: true });
      writeFileSync(join(otherCopy, 'plan.txt'), 'the other room’s plan');
      await expect(postWith([join(otherCopy, 'plan.txt')])).rejects.toMatchObject({
        decision: { payload: { status: 'approval_required' } },
      });
      expect(postsIn(room)).toHaveLength(0);
    });

    it('records nothing for a reply let through whose post is refused later', async () => {
      mkdirSync(join(cwd, 'a-folder'));
      await expect(postWith(['a-folder'])).rejects.toThrow();
      expect(postsIn(room)).toHaveLength(0);
      expect(ownRoomRows()).toEqual([]);
      // Nor does a later post from the same chat pick it up.
      await expect(postInto(otherRoom)).rejects.toMatchObject({
        decision: { payload: { status: 'approval_required' } },
      });
      expect(ownRoomRows()).toEqual([]);
    });

    it('records nothing when a later post into the same room skips the check', async () => {
      mkdirSync(join(cwd, 'a-folder'));
      await expect(postWith(['a-folder'])).rejects.toThrow();
      // The owner's clean turn on the chat: its post never reaches the hold.
      await communityTurn(null, false);
      await expect(postInto(room)).resolves.toMatchObject({ posted: true });
      expect(ownRoomRows()).toEqual([]);
      const [landed] = postsIn(room);
      expect(isOwnRoomPost(landed!.id, room.id, seat)).toBe(false);
    });
  });

  it('asks when the rule was never wired, as before startup sets it', async () => {
    setOwnRoomReplyCheck(undefined);
    await communityTurn(room.id, true);
    await expect(postInto(room)).rejects.toMatchObject({
      decision: { payload: { status: 'approval_required' } },
    });
    expect(postsIn(room)).toHaveLength(0);
  });

  it('asks when nothing explains the start', async () => {
    await communityTurn(room.id, false);
    await expect(postInto(room)).rejects.toMatchObject({
      decision: { payload: { status: 'approval_required' } },
    });
    expect(postsIn(room)).toHaveLength(0);
  });

  it('asks on a later turn once an earlier one on the same chat read a page', async () => {
    await communityTurn(room.id, true);
    noteReadMark(seat, '/agents/bo', { kind: 'web', host: 'example.test' });
    await communityTurn(room.id, true);
    await expect(postInto(room)).rejects.toMatchObject({
      decision: { payload: { status: 'approval_required' } },
    });
  });

  it('asks after the seat moves, when the chat it replaced read a page', async () => {
    await communityTurn(room.id, true);
    noteReadMark(seat, '/agents/bo', { kind: 'web', host: 'example.test' });
    const [moved, fresh] = [`${seat}-moved`, `${seat}-fresh`];
    await communityTurn(null, false);
    carrySessionMarks(seat, moved);
    seat = moved;
    await communityTurn(room.id, true);
    // The moved chat still holds the page; a chat that only ever took this room's words passes.
    expect(allowOwnRoomReply(moved, room.id)).toBe(false);
    seat = fresh;
    await communityTurn(room.id, true);
    expect(allowOwnRoomReply(fresh, room.id)).toBe(true);
  });

  describe('across a restart', () => {
    let db: Db;

    /**
     * What a restart forgets: every in-memory set, start and record. The database stays, and the
     * seat's chat row now predates the process, so the chat reads as one that ran before it.
     */
    function restart(): void {
      resetLiveOutsiderTurns();
      resetCarriedSources();
      resetOwnRoomWords();
      setContinuationHoldDb(db);
      db.insert(sessionMetadata)
        .values({ sessionId: seat, runtime: null, createdAt: '2026-01-01T00:00:00.000Z' })
        .onConflictDoNothing()
        .run();
    }

    beforeEach(() => {
      db = createTestDb();
      setOutsideWordsDb(db);
    });
    afterEach(() => {
      setContinuationHoldDb(undefined);
      setOutsideWordsDb(undefined);
    });

    it('posts the next reply from a seat that took only its room’s words', async () => {
      await communityTurn(room.id, true);
      restart();
      await communityTurn(room.id, true);
      await expect(postInto(room)).resolves.toMatchObject({ posted: true });
    });

    it('asks after a restart once the seat read a page before it', async () => {
      await communityTurn(room.id, true);
      noteReadMark(seat, '/agents/bo', { kind: 'web', host: 'example.test' });
      restart();
      await communityTurn(room.id, true);
      await expect(postInto(room)).rejects.toMatchObject({
        decision: { payload: { status: 'approval_required' } },
      });
    });

    it('asks after a restart when nothing was saved', async () => {
      await communityTurn(room.id, true);
      db = createTestDb();
      setOutsideWordsDb(db);
      restart();
      await communityTurn(room.id, true);
      await expect(postInto(room)).rejects.toMatchObject({
        decision: { payload: { status: 'approval_required' } },
      });
    });
  });

  it('asks when an earlier turn on the same chat took words from another room', async () => {
    await communityTurn(otherRoom.id, true);
    await communityTurn(room.id, true);
    await expect(postInto(room)).rejects.toMatchObject({
      decision: { payload: { status: 'approval_required' } },
    });
  });
});

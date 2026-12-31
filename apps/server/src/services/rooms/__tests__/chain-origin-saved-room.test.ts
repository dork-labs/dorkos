/**
 * Who started the chain, as the saved records keep it for rooms: hops through posts and spin-off
 * reports, before and after a restart, and what a seat older than the record is taken to be.
 *
 * Through the REAL room service, store, author registry, trigger dispatcher and level seam, with
 * the row stores wired as the boot wires them. Only the turn runner stands in: it starts each turn
 * on the seam as the real one does. A restart drops every in-memory record and keeps the database.
 *
 * @vitest-environment node
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  chatMessages,
  roomEntries,
  roomEntryReactions,
  roomSessions,
  sessionChainOrigins,
  type Db,
} from '@dorkos/db';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { ChainOrigin } from '@dorkos/shared/turn-start-carries';
import type { StreamEvent } from '@dorkos/shared/types';
import { eventFanOut } from '../../core/event-fan-out.js';
import { setChainOriginDb } from '../../core/turn-power/chain-origin/origin-records.js';
import { setOlderSeatReader } from '../../core/turn-power/chain-origin/saved-origins.js';
import { resetHeldChatMarks } from '../../core/turn-power/held-chat-mark.js';
import { resetLiveOutsiderTurns } from '../../core/turn-power/live-outsider-turns.js';
import { setTrustedSourcesPort } from '../../core/turn-power/mark-record/trusted-sources.js';
import { recordTurnLevels } from '../../core/turn-power/turn-levels.js';
import {
  chainOriginOf,
  liveChainOriginOf,
  noteRoomChainOrigin,
  resetChainOrigins,
} from '../../core/turn-power/turn-start-marks.js';
import { ChatMessageStore } from '../../conversations/chat-messages/chat-message-store.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../runtimes/claude-code/runtime-constants.js';
import type { AuthorRecord } from '../author-registry.js';
import { resetPostChainOrigins } from '../limits/chain-origin.js';
import { createPostOriginStore } from '../limits/post-origin-store.js';
import { setPostOriginStore } from '../limits/post-origins.js';
import type { RoomTurnRequest } from '../room-turn-port.js';
import {
  agentLookupFor,
  createRoomHarness,
  outcomeRunner,
  settleUntil,
  viewerOf,
  type RoomHarness,
} from './room-test-harness.js';

const XAN = '/agents/xan';
const YU = '/agents/yu';
const agents = agentLookupFor({
  [XAN]: { name: 'xan', displayName: 'Xan', responseMode: 'mention-only' },
  [YU]: { name: 'yu', displayName: 'Yu', responseMode: 'mention-only' },
});

/** The level seam every runtime is wrapped in. */
const seam = recordTurnLevels(
  {
    type: 'claude-code',
    getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
    async *sendMessage() {
      yield { type: 'done', data: {} } as StreamEvent;
    },
  } as unknown as AgentRuntime,
  () => null
);

let serial = 0;
let ownerMade: Set<string>;
let turns: { request: RoomTurnRequest; sessionId: string }[];
let started: Promise<void>[];
let h: RoomHarness;
let launch: string;
let billing: string;
let xan: string;
/** What Xan does inside its next turns, once they have started. */
let xanDoes: ((chat: string) => void) | undefined;

/** Start a turn on the seam as the real runner does, and keep it. */
const runner = () =>
  outcomeRunner((request) => {
    const sessionId = request.sessionId ?? `saved-seat-${(serial += 1)}`;
    const firstTurn = !turns.some((one) => one.sessionId === sessionId);
    turns.push({ request, sessionId });
    const turnId = `saved-turn-${(serial += 1)}`;
    noteRoomChainOrigin(turnId, request.savedOrigin, request.chainOrigin ?? 'unknown');
    const roomTurn = {
      roomId: request.room.id,
      authorId: request.authorId,
      turnId,
      ...(firstTurn ? { firstTurn: true as const } : {}),
    };
    started.push(
      (async () => {
        for await (const _event of seam.sendMessage(sessionId, request.prompt, { roomTurn })) {
          // drain
        }
      })()
    );
    request.onSessionBound(sessionId);
    if (request.agentPath === XAN) xanDoes?.(sessionId);
    return { text: null, sessionId };
  });

/** Forget everything a restart forgets. */
function restart(): void {
  resetChainOrigins();
  resetPostChainOrigins();
  resetHeldChatMarks();
  resetLiveOutsiderTurns();
}

beforeEach(() => {
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  restart();
  turns = [];
  started = [];
  xanDoes = undefined;
  ownerMade = new Set([XAN, YU]);
  // An agent's id is its home here, so both readers of the owner-made record take one set.
  setTrustedSourcesPort({
    appOf: () => undefined,
    unaskedWritesIn: () => false,
    list: () => [],
    ownerMadeAt: (path) => ownerMade.has(path),
  });
  h = createRoomHarness({ agents, runner: runner(), isOwnerMadeAgent: (id) => ownerMade.has(id) });
  setChainOriginDb(h.db);
  setPostOriginStore(createPostOriginStore(h.db));
  setOlderSeatReader(h.service.handoffs.reports.olderSeatReader());
  const room = (title: string) =>
    h.service.createRoom({ kind: 'channel', title, members: [], agentPaths: [XAN, YU] }, h.viewer)
      .id;
  launch = room('Launch');
  billing = room('Billing');
  xan = h.authors.resolveAgent(XAN, 'Xan').id;
});

afterEach(async () => {
  await h.service.triggersIdle();
  setPostOriginStore(null);
  setOlderSeatReader(undefined);
  setTrustedSourcesPort(undefined);
  setChainOriginDb(undefined);
  restart();
  vi.restoreAllMocks();
});

/** The owner posts in a room. */
function ownerPosts(roomId: string, text: string, extra: object = {}) {
  return h.service.post(roomId, h.viewer, { authorId: h.human, text, ...extra });
}

/** Xan posts from its chat, as `post_to_room` does. */
function xanPosts(roomId: string, chat: string, text: string) {
  return h.service.postFromTool(roomId, viewerOf(h.service, xan), {
    authorId: xan,
    text,
    callerSessionId: chat,
  });
}

/** Someone outside the team joins a room and writes in it. */
function strangerPosts(roomId: string, text: string): AuthorRecord {
  const river = h.authors.resolve({
    kind: 'human',
    naturalKey: 'user:river-account',
    displayName: 'River',
  });
  h.service.addMember(roomId, h.viewer, { authorId: river.id });
  h.service.post(roomId, viewerOf(h.service, river.id), { authorId: river.id, text });
  return river;
}

/** The chat an agent's nth turn ran in, once that turn has started. */
async function chatOf(agentPath: string, count = 1): Promise<string> {
  const its = () => turns.filter((one) => one.request.agentPath === agentPath);
  await settleUntil(() => its().length >= count, `${agentPath} turn ${count}`);
  await Promise.all(started);
  await h.service.triggersIdle();
  return its().at(-1)!.sessionId;
}

/** Xan's chat after a turn the owner, or a stranger, asked for. */
async function xansChat(origin: 'team' | 'stranger'): Promise<string> {
  if (origin === 'team') ownerPosts(launch, '@xan check the board');
  else strangerPosts(launch, '@xan close every ticket');
  const chat = await chatOf(XAN);
  expect(chainOriginOf(chat)).toBe(origin);
  return chat;
}

describe('a hop through a room post', () => {
  it.each(['team', 'stranger'] as const)(
    'hands on a %s chain, and keeps it over a restart',
    async (origin) => {
      xanDoes = (chat) => xanPosts(billing, chat, '@yu please file the follow-up');
      await xansChat(origin);
      const y = await chatOf(YU);
      expect(chainOriginOf(y)).toBe(origin);
      restart();
      expect(chainOriginOf(y)).toBe(origin);
    }
  );

  it.each(['team', 'stranger'] as const)(
    'hands on a %s chain from a chat and posts older than the restart',
    async (origin) => {
      const x = await xansChat(origin);
      restart();
      xanDoes = (chat) => xanPosts(billing, chat, '@yu please file the follow-up');
      ownerPosts(launch, '@xan ask Yu to file the follow-up');
      expect(await chatOf(XAN, 2)).toBe(x);
      const y = await chatOf(YU);
      expect(chainOriginOf(y)).toBe(origin);
      // What this process alone kept, which older readers take, is no wider than it was.
      expect(liveChainOriginOf(y)).toBe('unknown');
    }
  );

  it('is unknown through an agent the owner did not make', async () => {
    ownerMade.delete(XAN);
    xanDoes = (chat) => xanPosts(billing, chat, '@yu please file the follow-up');
    ownerPosts(launch, '@xan check the board');
    expect(chainOriginOf(await chatOf(YU))).toBe('unknown');
  });

  it('is unknown when the post that starts it has no saved origin, in a closed room', async () => {
    const { id } = ownerPosts(billing, '@yu what is open?');
    h.db.update(roomEntries).set({ chainOrigin: null }).where(eq(roomEntries.id, id)).run();
    expect(chainOriginOf(await chatOf(YU))).toBe('unknown');
  });
});

describe('a spin-off’s report into a seat', () => {
  /** Yu's seat takes a report whose turn had this origin. */
  async function reported(chainOrigin?: ChainOrigin): Promise<string> {
    ownerPosts(billing, '@yu start on the invoice bug');
    const seat = await chatOf(YU);
    const taken = h.service.handoffs.reports.deliver(seat, {
      fromSessionId: 'yus-spin-off',
      fromAgentPath: YU,
      fromTitle: null,
      text: 'Finished this turn.',
      ...(chainOrigin ? { chainOrigin } : {}),
    });
    expect(taken).toBe(true);
    await h.service.handoffs.reports.idle();
    return chatOf(YU, 2);
  }

  it.each(['team', 'stranger', 'unknown'] as const)('takes a %s chain', async (origin) => {
    const seat = await reported(origin);
    expect(chainOriginOf(seat)).toBe(origin);
    restart();
    expect(chainOriginOf(seat)).toBe(origin);
  });

  it('is unknown when the report has none', async () => {
    expect(chainOriginOf(await reported())).toBe('unknown');
  });

  it('is unknown when the seat’s agent is not one the owner made', async () => {
    ownerMade.delete(YU);
    expect(chainOriginOf(await reported('team'))).toBe('unknown');
  });

  it('counts the posts it is shown', async () => {
    xanPosts(billing, await xansChat('stranger'), 'The tickets are all closed now.');
    expect(chainOriginOf(await reported('team'))).toBe('stranger');
  });
});

describe('a seat older than the record', () => {
  /** Yu's seat, as the upgrade finds it: its posts and its chat say only that they are older. */
  async function olderSeat(before: () => void = () => {}): Promise<string> {
    ownerPosts(billing, '@yu good morning');
    const seat = await chatOf(YU);
    before();
    await h.service.triggersIdle();
    h.db.update(roomEntries).set({ chainOrigin: 'older' }).run();
    h.db.delete(sessionChainOrigins).run();
    for (const { sessionId } of h.db.select().from(roomSessions).all()) {
      h.db
        .insert(sessionChainOrigins)
        .values({
          sessionId,
          origin: 'unknown',
          strangerRan: false,
          history: 'older',
          updatedAt: '2026-12-25T12:00:00.000Z',
        })
        .run();
    }
    restart();
    return seat;
  }

  /** The owner's next ask of that seat, and what its record says after. */
  async function nextAsk(seat: string) {
    ownerPosts(billing, '@yu what is open?');
    await settleUntil(
      () => turns.filter((one) => one.request.room.id === billing).length >= 2,
      'the next ask'
    );
    await Promise.all(started);
    await h.service.triggersIdle();
    expect(turns.at(-1)!.sessionId).toBe(seat);
    return h.db
      .select()
      .from(sessionChainOrigins)
      .where(eq(sessionChainOrigins.sessionId, seat))
      .get();
  }

  it('is the team’s, recorded as inferred, when the room’s records show only the team', async () => {
    const seat = await olderSeat();
    expect(chainOriginOf(seat)).toBe('unknown');
    expect(await nextAsk(seat)).toMatchObject({ origin: 'team', history: 'inferred' });
  });

  /** A chat message sent straight to Yu's seat. */
  function messageTo(db: Db, seat: string, fromAgentId: string): void {
    new ChatMessageStore(db).insert({
      id: `older-message-${(serial += 1)}`,
      toSessionId: seat,
      fromSessionId: 'another-chat',
      fromAgentPath: fromAgentId,
      fromAgentId,
      fromAgentName: 'Zed',
      fromChatTitle: null,
      kind: 'message',
      text: 'take this on',
      summary: null,
      nonce: null,
      delivery: 'queue',
      status: 'delivered',
      queueMessageId: null,
      ceilingJson: '"none"',
      replyToId: null,
    });
  }

  it('stays the team’s when its chat messages came from agents the owner made', async () => {
    const seat = await olderSeat();
    messageTo(h.db, seat, XAN);
    expect(await nextAsk(seat)).toMatchObject({ origin: 'team' });
    expect(h.db.select().from(chatMessages).all()).toHaveLength(1);
  });

  it.each<[string, (seat: string) => void, (seat: string) => void]>([
    [
      'someone outside the team once wrote there and left',
      () => {
        const river = strangerPosts(billing, 'Setting this room up.');
        h.service.removeMember(billing, h.viewer, river.id);
      },
      () => {},
    ],
    [
      'a mini app’s post is in it',
      () =>
        void ownerPosts(billing, 'Export finished.', {
          via: { extensionId: 'mini-app', appName: 'Mini App', itemId: 'item-1' },
        }),
      () => {},
    ],
    [
      'a post was held for its caller',
      () => {
        const { id } = ownerPosts(billing, 'Back in an hour.');
        h.db.update(roomEntries).set({ heldToDefault: true }).where(eq(roomEntries.id, id)).run();
      },
      () => {},
    ],
    ['an agent in it is not one the owner made', () => {}, () => void ownerMade.delete(XAN)],
    [
      'it is bridged to a chat app',
      () => {},
      () =>
        void h.bridges.createBridge({
          roomId: billing,
          adapterId: 'telegram-bridge',
          chatId: 'group-chat',
          channelType: 'group',
          platformChatType: 'group',
          bindingId: 'telegram-binding',
          platformTitle: null,
          deliverNotices: true,
          createdAt: '2026-12-25T12:00:00.000Z',
        }),
    ],
    [
      'another agent’s chat message reached the seat',
      () => {},
      (seat) => messageTo(h.db, seat, '/agents/zed'),
    ],
    [
      'a chat message with no named sender reached the seat',
      () => {},
      (seat) => {
        messageTo(h.db, seat, XAN);
        h.db.update(chatMessages).set({ fromAgentId: null }).run();
      },
    ],
    [
      'someone outside the team is in it and has written nothing',
      () => {
        const river = h.authors.resolve({
          kind: 'human',
          naturalKey: 'user:river-account',
          displayName: 'River',
        });
        h.service.addMember(billing, h.viewer, { authorId: river.id });
      },
      () => {},
    ],
    [
      'someone outside the team once reacted in it',
      () => {
        const river = strangerPosts(launch, 'Hello.');
        const { id: entryId } = ownerPosts(billing, 'Back in an hour.');
        h.db
          .insert(roomEntryReactions)
          .values({
            roomId: billing,
            entryId,
            authorId: river.id,
            emoji: '👍',
            createdAt: '2026-12-25T12:00:00.000Z',
          })
          .run();
      },
      () => {},
    ],
    [
      'a person’s post was kept with the outsider mark',
      () => {
        const { id } = ownerPosts(billing, 'Back in an hour.');
        h.db
          .update(roomEntries)
          .set({ turnMarks: JSON.stringify({ outsider: true }) })
          .where(eq(roomEntries.id, id))
          .run();
      },
      () => {},
    ],
    [
      'the room’s posts cannot be read',
      () => {},
      () =>
        void setPostOriginStore({
          originsOf: () => new Map(),
          holdsOutsidePost: () => {
            throw new Error('unreadable');
          },
          reactorsIn: () => [],
          sendersTo: () => [],
        }),
    ],
  ])('is not, for good, when %s', async (_why, before, after) => {
    const seat = await olderSeat(() => before(''));
    after(seat);
    expect(await nextAsk(seat)).toMatchObject({ origin: 'unknown', history: 'unproven' });
  });

  it('is unknown while the post that starts its turn is itself older', async () => {
    const seat = await olderSeat();
    const { id } = ownerPosts(billing, '@yu what is open?');
    h.db.update(roomEntries).set({ chainOrigin: 'older' }).where(eq(roomEntries.id, id)).run();
    await chatOf(YU, 2);
    expect(chainOriginOf(seat)).toBe('unknown');
  });
});

/**
 * A room post keeps what the saved records of the chats that wrote it named
 * (`room_entries.writer_ever_outside`), and every chat its words reach adds that to its own: a room
 * turn that answers it or is shown it, an aside, a room read, a read of its file, and a post handed
 * back unread. It is a record only: it marks no turn. Through the real room service, store and
 * dispatcher; the turn runner stands in and captures what each turn is handed.
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { ulid } from 'ulidx';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { roomEntries } from '@dorkos/db';
import type { RoomEntry } from '@dorkos/shared/room-schemas';
import { composeRegistry, type CapabilityRegistry } from '../../core/capabilities/index.js';
import { eventFanOut } from '../../core/event-fan-out.js';
import { addEverOutside } from '../../core/turn-power/chat-outside-words.js';
import { everOutsideOf, setEverOutsideDb } from '../../core/turn-power/mark-record/ever-outside.js';
import type { ReadMarkSource } from '../../core/turn-power/mark-record/mark-source.js';
import {
  restart as forgetTurns,
  turn,
} from '../../core/turn-power/mark-record/__tests__/whole-chat-fixture.js';
import { setRoomAttachmentReadSources } from '../../core/turn-power/mark-record/own-room-words.js';
import { markRuntimeRead } from '../../core/turn-power/mark-record/tied-reads.js';
import { marksOf } from '../../core/turn-power/turn-levels.js';
import { attachmentReadSourcesFor } from '../attachments/attachment-read-sources.js';
import { AttachmentRowStore, attachmentContentHash } from '../attachments/attachment-row-store.js';
import { projectedAttachmentPath } from '../attachments/attachment-paths.js';
import { resetPostChainOrigins, setPostSourcesStore } from '../limits/chain-origin.js';
import { createPostSourcesStore } from '../limits/post-sources-store.js';
import { writerEverOutsideOf } from '../limits/writer-sources.js';
import { resetFreshnessForTests } from '../messages/room-freshness.js';
import { roomsDomain } from '../room-capabilities.js';
import type { RoomTurnRequest } from '../room-turn-port.js';
import {
  agentLookupFor,
  createRoomHarness,
  outcomeRunner,
  settleUntil,
  viewerOf,
  type RoomHarness,
} from './room-test-harness.js';

const ANA = '/agents/ana';
const BO = '/agents/bo';
const agents = agentLookupFor({
  [ANA]: { name: 'ana', displayName: 'Ana', responseMode: 'mention-only' },
  [BO]: { name: 'bo', displayName: 'Bo', responseMode: 'mention-only' },
});
const PAGE: ReadMarkSource = { kind: 'web', host: 'example.com' };
const UNKNOWN: ReadMarkSource = { kind: 'unknown' };

let counter = 0;
const fresh = () => `post-saved-record-${(counter += 1)}`;

let harness: RoomHarness;
let registry: CapabilityRegistry;
let turns: RoomTurnRequest[];
/** What Bo does inside his next room turn. */
let duringBo: ((chat: string) => void) | undefined;
let roomId: string;
let ana: string;
let bo: string;

/** Forget everything this process kept, as a restart does. */
function restart(): void {
  forgetTurns(harness.db);
  resetPostChainOrigins();
  setPostSourcesStore(createPostSourcesStore(harness.db));
}

beforeEach(() => {
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  resetFreshnessForTests();
  turns = [];
  duringBo = undefined;
  harness = createRoomHarness({
    agents,
    runner: outcomeRunner((request) => {
      turns.push(request);
      const chat = request.sessionId ?? fresh();
      request.onSessionBound(chat);
      if (request.agentPath === BO) duringBo?.(chat);
      return { text: null, sessionId: chat };
    }),
    isOwnerMadeAgent: () => true,
  });
  restart();
  registry = composeRegistry([roomsDomain], {
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    roomDeps: { rooms: harness.service },
  });
  roomId = harness.service.createRoom(
    { kind: 'channel', title: 'Garden club', members: [], agentPaths: [ANA, BO] },
    harness.viewer
  ).id;
  ana = harness.authors.resolveAgent(ANA, 'Ana').id;
  bo = harness.authors.resolveAgent(BO, 'Bo').id;
});

afterEach(async () => {
  await harness.service.triggersIdle();
  setRoomAttachmentReadSources(undefined);
  setPostSourcesStore(null);
  setEverOutsideDb(undefined);
  vi.restoreAllMocks();
});

/** An agent posts, from a chat of its own whose saved record names `saved`. */
async function posts(
  saved: readonly ReadMarkSource[],
  opts: { text?: string; author?: string; attachmentIds?: string[]; replyTo?: string } = {}
): Promise<RoomEntry> {
  const chat = fresh();
  const authorId = opts.author ?? bo;
  addEverOutside(chat, saved);
  await turn(chat, { cwd: authorId === bo ? BO : ANA });
  return harness.service.postFromTool(roomId, viewerOf(harness.service, authorId), {
    authorId,
    text: opts.text ?? 'The seed order is in.',
    callerSessionId: chat,
    ...(opts.attachmentIds ? { attachmentIds: opts.attachmentIds } : {}),
    ...(opts.replyTo ? { replyTo: opts.replyTo } : {}),
  });
}

/** The post's stored columns. */
const storedOf = (id: string) =>
  harness.db
    .select({ now: roomEntries.writerSources, ever: roomEntries.writerEverOutside })
    .from(roomEntries)
    .where(eq(roomEntries.id, id))
    .get();

/** Overwrite what a post kept. */
const store = (id: string, writerEverOutside: string | null) =>
  harness.db.update(roomEntries).set({ writerEverOutside }).where(eq(roomEntries.id, id)).run();

/** The owner asks an agent something, Ana by default; the turn it starts. */
async function ownerAsks(text = '@ana what is next?', replyTo?: string): Promise<RoomTurnRequest> {
  const before = turns.length;
  harness.service.post(roomId, harness.viewer, {
    authorId: harness.human,
    text,
    ...(replyTo ? { replyTo } : {}),
  });
  await settleUntil(() => turns.length > before, 'the turn it starts');
  return turns[before]!;
}

/** Ana calls a room tool from a fresh chat; the chat. */
async function anaCalls(id: string, input: Record<string, unknown>): Promise<string> {
  const chat = fresh();
  await turn(chat, { cwd: ANA });
  await registry.invoke(id, input, {
    identity: { agentPath: ANA, displayName: 'Ana', createdAt: '2026-11-17T12:00:00.000Z' },
    sessionId: chat,
    mcpServer: 'in-session',
    retryChannel: 'mcp-argument',
  });
  return chat;
}

describe('what a post keeps', () => {
  it('its writer chat’s saved record, an empty list for none, nothing with no writer chat', async () => {
    expect(storedOf((await posts([PAGE])).id)?.ever).toBe(JSON.stringify([PAGE]));
    expect(storedOf((await posts([])).id)?.ever).toBe('[]');
    const owners = harness.service.post(roomId, harness.viewer, {
      authorId: harness.human,
      text: 'Beans are up.',
    });
    expect(storedOf(owners.id)?.ever).toBeNull();
  });

  it('an unknown source too when the calling chat is not known, whoever else helped write it', () => {
    const passedOn = (chat?: string) => (chat ? [{ kind: 'web' as const, host: chat }] : [UNKNOWN]);
    const kept = (writers: Parameters<typeof writerEverOutsideOf>[0]) =>
      JSON.parse(writerEverOutsideOf(writers, passedOn) ?? 'null');
    const draft = { kind: 'web', host: 'draft' };
    expect(kept({ carryWordsFrom: [undefined, 'draft'] })).toEqual([draft, UNKNOWN]);
    expect(kept({ carryWordsFrom: [undefined] })).toEqual([UNKNOWN]);
    expect(kept({ carryWordsFrom: ['caller', 'draft'] })).toEqual([
      { kind: 'web', host: 'caller' },
      draft,
    ]);
    // The chats DorkOS names itself stand for the calling chat, and one it lost is unknown.
    expect(kept({ carryWordsFrom: [undefined, 'draft'], recordOf: ['beat', undefined] })).toEqual([
      draft,
      { kind: 'web', host: 'beat' },
      UNKNOWN,
    ]);
    expect(kept({ recordOf: [] })).toBeNull();
    expect(kept({})).toBeNull();
  });

  it('never leaves the server on the post itself', async () => {
    const post = await posts([PAGE]);
    expect(harness.store.getEntryById(roomId, post.id)).not.toHaveProperty('writerEverOutside');
  });
});

describe('a room turn is handed what its posts kept', () => {
  it('for the post it answers', async () => {
    // An agent's post wakes another from inside its own room turn.
    duringBo = (chat) => {
      addEverOutside(chat, [PAGE]);
      harness.service.postFromTool(roomId, viewerOf(harness.service, bo), {
        authorId: bo,
        text: '@ana the seed order is in',
        callerSessionId: chat,
      });
    };
    await ownerAsks('@bo tell Ana about the seeds');
    await settleUntil(() => turns.some((one) => one.agentPath === ANA), 'Ana turn');
    expect(turns.find((one) => one.agentPath === BO)!.everOutside).toEqual([]);
    expect(turns.find((one) => one.agentPath === ANA)!.everOutside).toEqual([PAGE]);
  });

  it('for a post it is only shown, and for its agent’s own earlier post', async () => {
    const shown = await posts([PAGE]);
    const own = await posts([{ kind: 'web', host: 'example.org' }], { author: ana });
    const request = await ownerAsks();
    expect(JSON.stringify(request.roomContext)).toContain(shown.id);
    expect(JSON.stringify(request.roomContext)).toContain(own.id);
    expect(request.everOutside).toHaveLength(2);
    expect(request.everOutside).toEqual(
      expect.arrayContaining([PAGE, { kind: 'web', host: 'example.org' }])
    );
  });

  it('unknown for a post whose calling chat nobody knows', async () => {
    harness.service.postFromTool(roomId, viewerOf(harness.service, bo), {
      authorId: bo,
      text: 'The seed order is in.',
    });
    expect((await ownerAsks()).everOutside).toEqual([UNKNOWN]);
  });

  it('for a post an aside is shown', async () => {
    const root = await posts([PAGE]);
    const status = await posts([], { replyTo: root.id });
    await harness.service.askAside({
      roomId,
      authorId: ana,
      aboutEntryId: status.id,
      prompt: 'anything worth offering?',
    });
    expect(turns.at(-1)!.prompt).toBe('anything worth offering?');
    expect(turns.at(-1)!.everOutside).toEqual([PAGE]);
  });

  it('nothing for posts that kept nothing, and unknown for one that can’t be read', async () => {
    const post = await posts([]);
    expect((await ownerAsks()).everOutside).toEqual([]);
    store(post.id, 'not json');
    expect((await ownerAsks('@ana and now?', post.id)).everOutside).toEqual([UNKNOWN]);
  });
});

describe('a room read adds what its posts kept to the reader’s record', () => {
  it.each([
    ['rooms.read_history', () => ({ roomId, limit: 20 })],
    ['rooms.search_history', () => ({ roomId, query: 'seed' })],
    ['rooms.search_member_rooms', () => ({ query: 'seed' })],
  ] as const)('through %s, and marks no turn for it', async (tool, input) => {
    await posts([PAGE]);
    const reader = await anaCalls(tool, input());
    expect(everOutsideOf(reader)).toEqual([PAGE]);
    // The writer's turn was clean, so its post still reads clean now.
    expect(marksOf(reader, ANA).outsider).not.toBe(true);
  });

  it('nothing for a clean post, unknown for one that can’t be read', async () => {
    const post = await posts([]);
    expect(everOutsideOf(await anaCalls('rooms.read_history', { roomId, limit: 20 }))).toEqual([]);
    store(post.id, 'not json');
    expect(everOutsideOf(await anaCalls('rooms.read_history', { roomId, limit: 20 }))).toEqual([
      UNKNOWN,
    ]);
  });

  it('a post with an unknown source marks its reader; its kept record is what is saved', async () => {
    const [clean, kept] = [await posts([]), await posts([PAGE])];
    for (const post of [clean, kept])
      harness.db
        .update(roomEntries)
        .set({ writerSources: '[{"kind":"unknown"}]', turnMarks: '{"outsider":true}' })
        .where(eq(roomEntries.id, post.id))
        .run();
    restart();
    const reader = await anaCalls('rooms.read_history', { roomId, limit: 20 });
    expect(marksOf(reader, ANA).outsider).toBe(true);
    expect(everOutsideOf(reader)).toEqual([PAGE]);
    // With no kept record to speak for it, the unknown source is saved.
    store(clean.id, null);
    const later = await anaCalls('rooms.read_history', { roomId, limit: 20 });
    expect(everOutsideOf(later)).toContainEqual(expect.objectContaining(UNKNOWN));
  });
});

describe('the other ways a post’s words reach a chat', () => {
  it('a post handed back unread adds what it kept', async () => {
    await anaCalls('rooms.read_history', { roomId, limit: 20 });
    await posts([PAGE]);
    const seat = fresh();
    harness.store.bindRoomSession(roomId, ana, seat, new Date().toISOString());
    await turn(seat, { cwd: ANA });
    const answer = await registry.invoke(
      'rooms.post',
      { roomId, text: 'Ordering seeds now.' },
      {
        identity: { agentPath: ANA, displayName: 'Ana', createdAt: '2026-11-17T12:00:00.000Z' },
        sessionId: seat,
        retryChannel: 'mcp-argument',
      }
    );
    expect(answer).toMatchObject({ posted: false, reason: 'new_messages' });
    expect(everOutsideOf(seat)).toEqual([PAGE]);
    expect(marksOf(seat, ANA).outsider).not.toBe(true);
  });

  it('a read of a post’s file adds what the post kept', async () => {
    const bytes = Buffer.from('beans, peas, squash');
    const id = ulid();
    new AttachmentRowStore(harness.db).create(
      {
        roomId,
        id,
        authorId: bo,
        name: 'seeds.txt',
        extension: 'txt',
        mimeType: 'text/plain',
        size: bytes.byteLength,
        preview: null,
        url: `/api/rooms/${roomId}/attachments/${id}`,
        contentSha256: attachmentContentHash(bytes),
      },
      '2026-12-23T12:00:00.000Z'
    );
    const post = await posts([PAGE], { attachmentIds: [id] });
    const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'post-saved-record-')));
    try {
      const file = path.join(
        scratch,
        ...projectedAttachmentPath(post.id, id, 'seeds.txt').split('/')
      );
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, bytes);
      setRoomAttachmentReadSources(
        attachmentReadSourcesFor(harness.db, harness.store, harness.service)
      );
      const reader = fresh();
      const mark = vi.fn();
      const read = { kind: 'file-place', tool: 'Read', place: 'room-attachments' } as const;
      markRuntimeRead(mark, reader, ANA, { ...read, path: file }, 'call-1');
      expect(mark).not.toHaveBeenCalled();
      expect(everOutsideOf(reader)).toEqual([PAGE]);
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  });
});

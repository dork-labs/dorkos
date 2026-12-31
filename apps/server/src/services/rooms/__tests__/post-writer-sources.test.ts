/**
 * A room post keeps where its writer chats' words came from on its own row (spec `fewer-asks`
 * §8.2.1), so a reader after a restart still gets them. A row that stores none, or one that does
 * not read back, passes on unknown. A read of a post's file passes on the post's sources only
 * while it is still the posted bytes. Through the real room service, store and author registry,
 * with the row stores wired as the boot wires them (`startup/steps/rooms.ts`).
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { wireTestMarks } from '../../core/record-producer/__tests__/wire-test-marks.js';
import { eq } from 'drizzle-orm';
import { ulid } from 'ulidx';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { roomEntries, type Db } from '@dorkos/db';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { ReadMarkSource } from '@dorkos/shared/computer-records';
import { PROJECTED_ATTACHMENTS_ROOT } from '@dorkos/shared/room-attachment-paths';
import type { StreamEvent } from '@dorkos/shared/types';
import { eventFanOut } from '../../core/event-fan-out.js';
import {
  markRunningTurnOutsider,
  marksOf,
  recordTurnLevels,
  setEntryMarksStore,
} from '../../core/turn-power/turn-levels.js';
import { resetChosenTurns } from '../../core/turn-power/full-autonomy.js';
import { resetLiveOutsiderTurns } from '../../core/turn-power/live-outsider-turns.js';
import { resetCarriedSources } from '../../core/turn-power/carried-sources.js';
import {
  roomFileReadSources,
  setRoomAttachmentReadSources,
} from '../../core/turn-power/mark-record/own-room-words.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../runtimes/claude-code/runtime-constants.js';
import { outsideTextHookMatcher } from '../../runtimes/claude-code/tool-gate/outside-text-hook.js';
import { auditToolHookMatchers } from '../../runtimes/claude-code/audit-tool-hooks.js';
import { attachmentReadSourcesFor } from '../attachments/attachment-read-sources.js';
import { AttachmentRowStore, attachmentContentHash } from '../attachments/attachment-row-store.js';
import { projectedAttachmentPath } from '../attachments/attachment-paths.js';
import { resetPostChainOrigins, setPostSourcesStore } from '../limits/chain-origin.js';
import { createEntryMarksStore } from '../limits/entry-marks-store.js';
import { createPostSourcesStore } from '../limits/post-sources-store.js';
import { roomReadPassedOn } from '../service/room-read-sources.js';
import {
  agentLookupFor,
  createRoomHarness,
  scriptedRunner,
  viewerOf,
  type RoomHarness,
} from './room-test-harness.js';

/** The sources alone of what a room read passes on. */
const roomReadSources = (...args: Parameters<typeof roomReadPassedOn>) =>
  roomReadPassedOn(...args).sources.map(({ source }) => source);

const XAN = '/agents/xan';
const YU = '/agents/yu';
wireTestMarks(XAN);
const agents = agentLookupFor({
  [XAN]: { name: 'xan', displayName: 'Xan', responseMode: 'mention-only' },
  [YU]: { name: 'yu', displayName: 'Yu', responseMode: 'mention-only' },
});
const WEB: ReadMarkSource = { kind: 'web', tool: 'WebFetch', host: 'example.com' };
const STORED_WEB = { kind: 'web', host: 'example.com' };
const UNKNOWN = expect.objectContaining({ kind: 'unknown' });

let counter = 0;
const fresh = () => `post-writer-sources-${(counter += 1)}`;

/** Run one turn in a chat set to Full autonomy, so its level is recorded. */
async function ranAtFull(sessionId: string) {
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'bypassPermissions'
  );
  for await (const _event of runtime.sendMessage(sessionId, 'hi')) {
    // drain
  }
}

/** A room service over `db`, its row stores wired as the boot wires them. */
function boot(db?: Db): RoomHarness {
  const harness = createRoomHarness({
    agents,
    runner: scriptedRunner(() => null),
    isOwnerMadeAgent: (agentId) => agentId === XAN || agentId === YU,
    ...(db ? { db } : {}),
  });
  setPostSourcesStore(createPostSourcesStore(harness.db));
  setEntryMarksStore(createEntryMarksStore(harness.db));
  return harness;
}

/** Forget everything this process kept, as a restart does. */
function restart() {
  resetPostChainOrigins();
  resetLiveOutsiderTurns();
  resetCarriedSources();
  resetChosenTurns();
}

let harness: RoomHarness;
let roomId: string;
let xan: string;
let scratch: string;

beforeEach(() => {
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  restart();
  harness = boot();
  roomId = harness.service.createRoom(
    { kind: 'channel', title: 'Garden club', members: [], agentPaths: [XAN, YU] },
    harness.viewer
  ).id;
  xan = harness.authors.resolveAgent(XAN, 'Xan').id;
  scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'post-writer-sources-')));
});

afterEach(() => {
  setPostSourcesStore(null);
  setEntryMarksStore(null);
  setRoomAttachmentReadSources(undefined);
  restart();
  fs.rmSync(scratch, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** Xan posts from a chat that read `reads` first, as `post_to_room` does. */
async function xanPosts(reads: readonly ReadMarkSource[], attachmentIds?: string[]) {
  const chat = fresh();
  await ranAtFull(chat);
  for (const source of reads) markRunningTurnOutsider(chat, XAN, source);
  return harness.service.postFromTool(roomId, viewerOf(harness.service, xan), {
    authorId: xan,
    text: 'The seed order is in.',
    callerSessionId: chat,
    ...(attachmentIds ? { attachmentIds } : {}),
  });
}

/** What a read of one post passes on, through `service`. */
function readOf(service: RoomHarness, entryId: string) {
  const entry = service.store.getEntryById(roomId, entryId)!;
  return roomReadSources(service.service, [{ roomId, entry }]);
}

/** The post's stored column, as written. */
function storedOf(entryId: string) {
  return harness.db
    .select({ writerSources: roomEntries.writerSources })
    .from(roomEntries)
    .where(eq(roomEntries.id, entryId))
    .get()?.writerSources;
}

/** Overwrite the post's stored column, as something other than this server might. */
function storeRaw(entryId: string, value: string | null) {
  harness.db
    .update(roomEntries)
    .set({ writerSources: value })
    .where(eq(roomEntries.id, entryId))
    .run();
}

describe('a post keeps its writers’ sources on its row', () => {
  it('a reader after a restart still gets the writer chat’s sources', async () => {
    const post = await xanPosts([WEB]);
    expect(readOf(harness, post.id)).toEqual([STORED_WEB]);
    restart();
    const after = boot(harness.db);
    expect(readOf(after, post.id)).toEqual([STORED_WEB]);
  });

  it('a clean post stores a clean list, and passes on nothing after a restart', async () => {
    const post = await xanPosts([]);
    expect(storedOf(post.id)).toBe('[]');
    restart();
    expect(readOf(boot(harness.db), post.id)).toEqual([]);
  });

  it('a marked post whose row stores none, or a value that does not read back, is unknown', async () => {
    const post = await xanPosts([WEB]);
    for (const raw of [null, 'not json', '[{"kind":"web","url":"https://example.com/?a=1"}]']) {
      storeRaw(post.id, raw);
      expect(readOf(harness, post.id), String(raw)).toEqual([UNKNOWN]);
    }
  });

  it('a clean post whose stored value does not read back is unknown', async () => {
    const post = await xanPosts([]);
    storeRaw(post.id, '[{"kind":"web"');
    expect(readOf(harness, post.id)).toEqual([UNKNOWN]);
  });

  it('a post with no calling chat stores none, and a stranger’s stores the room’s source', () => {
    const shell = harness.service.post(roomId, viewerOf(harness.service, xan), {
      authorId: xan,
      text: 'Posted from a shell.',
    });
    expect(storedOf(shell.id)).toBeNull();
    const river = harness.authors.resolveExternal({
      platformType: 'telegram',
      instanceId: 'bot-example',
      platformUserId: 'platform-person-3',
      displayName: 'River',
    });
    harness.service.addMember(roomId, harness.viewer, { authorId: river.id });
    const stranger = harness.service.post(roomId, viewerOf(harness.service, river.id), {
      authorId: river.id,
      text: 'Hello from the bridge.',
    });
    expect(storedOf(stranger.id)).toBe('[{"kind":"room"}]');
  });
});

describe('a read of a post’s file passes on the post’s sources while it is the posted bytes', () => {
  const BYTES = Buffer.from('beans, peas, squash');

  /** Stage a file for Xan, as the agent attachment path does; `hashed: false` keeps no hash. */
  function stage(bytes: Buffer, opts: { hashed?: boolean } = {}) {
    const id = ulid();
    new AttachmentRowStore(harness.db).create(
      {
        roomId,
        id,
        authorId: xan,
        name: 'seeds.txt',
        extension: 'txt',
        mimeType: 'text/plain',
        size: bytes.byteLength,
        preview: null,
        url: `/api/rooms/${roomId}/attachments/${id}`,
        ...(opts.hashed === false ? {} : { contentSha256: attachmentContentHash(bytes) }),
      },
      '2026-12-23T12:00:00.000Z'
    );
    return id;
  }

  /** Project the posted file into an agent's folder, as the projector names it. */
  function project(entryId: string, attachmentId: string, bytes: Buffer) {
    const file = path.join(
      scratch,
      ...projectedAttachmentPath(entryId, attachmentId, 'seeds.txt').split('/')
    );
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    return file;
  }

  /** What a runtime's read of `file` passes on, through the boot's wiring. */
  function readFile(file: string) {
    setRoomAttachmentReadSources(
      attachmentReadSourcesFor(harness.db, harness.store, harness.service)
    );
    return roomFileReadSources({
      kind: 'file-place',
      tool: 'Read',
      place: 'room-attachments',
      path: file,
    }).sources;
  }

  /** Claude Code's hooks for one `Read` of `file` from a fresh chat of Xan's: marked before, after. */
  async function hookRead(file: string, during?: () => void) {
    setRoomAttachmentReadSources(
      attachmentReadSourcesFor(harness.db, harness.store, harness.service)
    );
    const chat = fresh();
    await ranAtFull(chat);
    const callId = ulid();
    const call = {
      tool_name: 'Read',
      tool_input: { file_path: file },
      tool_use_id: callId,
      session_id: chat,
      transcript_path: '/tmp/made-up.jsonl',
      cwd: scratch,
    };
    const options = { signal: new AbortController().signal };
    const pre = outsideTextHookMatcher(() => chat, XAN).hooks[0]!;
    await pre({ hook_event_name: 'PreToolUse', ...call } as never, callId, options);
    const before = marksOf(chat, XAN).outsider === true;
    during?.();
    const post = { hook_event_name: 'PostToolUse', tool_response: {}, ...call };
    // Every PostToolUse entry a launch registers that the CLI would run for a `Read`.
    const after = auditToolHookMatchers({ sessionId: chat, turn: { cwd: scratch } }).PostToolUse;
    for (const entry of after.filter(
      (one) => !one.matcher || new RegExp(one.matcher).test('Read')
    )) {
      for (const hook of entry.hooks) await hook(post as never, callId, options);
    }
    return { before, after: marksOf(chat, XAN).outsider === true };
  }

  const asAttachment = { kind: 'file-place', place: 'room-attachments' };

  it('passes on the post’s sources, and nothing for a clean post', async () => {
    const marked = stage(BYTES);
    const post = await xanPosts([WEB], [marked]);
    expect(readFile(project(post.id, marked, BYTES))).toEqual([STORED_WEB]);
    const clean = stage(BYTES);
    const cleanPost = await xanPosts([], [clean]);
    expect(readFile(project(cleanPost.id, clean, BYTES))).toEqual([]);
  });

  it('keeps the read a room attachment’s once the file is overwritten', async () => {
    const id = stage(BYTES);
    const post = await xanPosts([], [id]);
    const file = project(post.id, id, BYTES);
    // The same size, so only the bytes tell it from the posted file.
    const changed = Buffer.from('beans, peas, rm -rf');
    expect(changed.byteLength).toBe(BYTES.byteLength);
    fs.writeFileSync(file, changed);
    expect(readFile(file)).toEqual([expect.objectContaining(asAttachment)]);
  });

  it('keeps the read a room attachment’s with no hash, no post, or outside the projected root', async () => {
    const unhashed = stage(BYTES, { hashed: false });
    const post = await xanPosts([], [unhashed]);
    expect(readFile(project(post.id, unhashed, BYTES))).toEqual([
      expect.objectContaining(asAttachment),
    ]);
    // A file named like a projected copy for a post that is not here.
    expect(readFile(project(ulid(), ulid(), BYTES))).toEqual([
      expect.objectContaining(asAttachment),
    ]);
    // The posted bytes, copied somewhere a projection never is, and a link to it from the root.
    const id = stage(BYTES);
    const posted = await xanPosts([], [id]);
    const elsewhere = path.join(scratch, 'elsewhere', path.basename(project(posted.id, id, BYTES)));
    fs.mkdirSync(path.dirname(elsewhere), { recursive: true });
    fs.writeFileSync(elsewhere, BYTES);
    expect(readFile(elsewhere)).toEqual([expect.objectContaining(asAttachment)]);
    const linked = path.join(scratch, PROJECTED_ATTACHMENTS_ROOT, 'link.txt');
    fs.symlinkSync(elsewhere, linked);
    expect(readFile(linked)).toEqual([expect.objectContaining(asAttachment)]);
  });

  it('Claude Code’s read of a clean post’s file marks nothing while the file stays the same', async () => {
    const id = stage(BYTES);
    const post = await xanPosts([], [id]);
    expect(await hookRead(project(post.id, id, BYTES))).toEqual({ before: false, after: false });
  });

  it('marks the read as a room attachment’s when the file changes while it is read', async () => {
    const id = stage(BYTES);
    const post = await xanPosts([], [id]);
    const file = project(post.id, id, BYTES);
    // The same size, so only the file's own change time tells.
    const during = () => fs.writeFileSync(file, Buffer.from('beans, peas, rm -rf'));
    expect(await hookRead(file, during)).toEqual({ before: false, after: true });
  });
});

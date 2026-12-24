/**
 * A file on a local post that was delivered to a Community, and then deleted, removed or erased
 * there, stops being offered here: the redaction sync drops its row and its stored bytes, the
 * room's attachment route answers 404, and an open window is told the entry has no files left
 * (DOR-2549). Driven through the REAL attachment route and the real local file store.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { roomDoorGroup } from '../../http/__tests__/composed-listener.js';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, stat } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { ulid } from 'ulidx';
import { createTestDb } from '@dorkos/test-utils/db';
import { communityOutbox, roomEntries, type Db } from '@dorkos/db';
import { eq } from 'drizzle-orm';
import type { CommunityEntry, CommunityRef } from '@dorkos/shared/community-adapter';
import type { RoomEvent } from '@dorkos/shared/room-schemas';
import type { AuthorRecord } from '../../services/rooms/author-registry.js';
import { viewerOfAuthor, viewerOf } from '../../services/rooms/__tests__/room-viewers.js';

const fixtureTarget = swappableServer();
const fixtureServer = fixtureTarget.server;

/** Who the route thinks is calling. */
let caller: AuthorRecord;

vi.mock('../room-caller.js', () => ({
  resolveCaller: () => caller,
  resolveCallerViewer: () => ({ author: caller, viewer: () => viewerOfAuthor(caller) }),
}));

vi.mock('../../services/core/config-manager.js', () => ({
  configManager: {
    get: () => undefined,
    getAll: () => ({}),
  },
}));

const { default: roomsRouter } = await import('../rooms.js');
const { createRoomSubsystem, setRoomService, setRoomAttachmentStores } =
  await import('../../services/rooms/index.js');
const { LocalRoomAttachmentStore } =
  await import('../../services/rooms/attachments/local-room-attachment-store.js');
const { AttachmentRowStore } =
  await import('../../services/rooms/attachments/attachment-row-store.js');
const { RemoteMirrorStore } = await import('../../services/communities/remote/mirror-store.js');
const { RemoteRedactionSync } =
  await import('../../services/communities/remote/remote-redaction-sync.js');
const { eventFanOut } = await import('../../services/core/event-fan-out.js');

const REF = 'remote_files' as CommunityRef;
const REMOTE_ROOM = 'general';

/** The Community's copy of the local post, as the redaction feed returns it now. */
function remoteNow(text: string, attachments: CommunityEntry['attachments'] = []) {
  return {
    entry: {
      community: REF,
      roomId: REMOTE_ROOM,
      id: 'remote-7',
      authorId: 'remote-agent',
      text,
      mentions: [],
      parentEntryId: null,
      threadRootEntryId: null,
      depth: 0,
      cursor: 'cursor-7' as CommunityEntry['cursor'],
      createdAt: '2026-09-29T00:00:00.000Z',
      attachments,
    },
    remoteSeq: 7,
    author: { memberId: 'remote-agent', displayName: 'Ana', kind: 'agent' as const },
  };
}

describe('a Community removal drops the local files of a delivered post', () => {
  let db: Db;
  let dorkHome: string;
  let store: InstanceType<typeof LocalRoomAttachmentStore>;
  let rows: InstanceType<typeof AttachmentRowStore>;
  let service: ReturnType<typeof createRoomSubsystem>['service'];
  let mirrors: InstanceType<typeof RemoteMirrorStore>;
  let human: AuthorRecord;
  let roomId: string;
  let pages: Array<{ items: unknown[]; nextCursor: string; hasMore: boolean }>;
  let published: RoomEvent[];
  let sync: InstanceType<typeof RemoteRedactionSync>;

  beforeEach(async () => {
    db = createTestDb();
    dorkHome = await mkdtemp(path.join(tmpdir(), 'dorkos-redaction-files-'));
    store = new LocalRoomAttachmentStore(dorkHome);
    rows = new AttachmentRowStore(db);
    const subsystem = createRoomSubsystem({ db, turns: { run: async () => ({}) } as never });
    service = subsystem.service;
    setRoomService(service);
    setRoomAttachmentStores({ attachments: store, rows });
    human = subsystem.authors.localHuman();
    caller = human;
    mirrors = new RemoteMirrorStore(db, subsystem.store, subsystem.authors);
    roomId = mirrors.ensureRoom({
      communityRef: REF,
      remoteRoomId: REMOTE_ROOM,
      title: 'General',
      topic: null,
      ownerAuthorId: human.id,
      accessors: [],
      authorizedAt: '2026-09-29T00:00:00.000Z',
    }).id;
    pages = [];
    published = [];
    const publish = service.stream.publish.bind(service.stream);
    vi.spyOn(service.stream, 'publish').mockImplementation((room, event) => {
      published.push(event);
      publish(room, event);
    });
    sync = new RemoteRedactionSync({
      db,
      mirrors,
      readers: () => ({
        readRedactions: async () => {
          const next = pages.shift();
          if (!next) throw new Error('no page scripted');
          return next as never;
        },
      }),
      attachmentBytes: store,
      publishRevisions: (localRoomId, seqs) => service.publishEntryRevisions(localRoomId, seqs),
    });
    const app = honoGroupListener([roomDoorGroup(), { path: '/api/rooms', routes: roomsRouter }]);
    fixtureTarget.mount(app);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dorkHome, { recursive: true, force: true });
  });

  /**
   * Store a file and stage its row, the way the upload route does, and record the Community's id
   * for it the way delivery does (omitted for a file delivered before ids were recorded).
   */
  async function stage(name: string, bytes: Buffer, communityId?: string): Promise<string> {
    const id = ulid();
    const extension = path.extname(name).slice(1);
    const { url } = await store.put(roomId, id, extension, bytes);
    rows.create(
      {
        roomId,
        id,
        authorId: human.id,
        name,
        extension,
        mimeType: 'application/octet-stream',
        size: bytes.length,
        preview: null,
        url,
      },
      new Date().toISOString()
    );
    if (communityId) rows.recordCommunityAttachmentId(roomId, id, communityId);
    return id;
  }

  /** The Community's record of a file it still has on the message. */
  function onCommunity(id: string, name: string, bytes: Buffer) {
    return {
      id,
      name,
      contentType: 'text/plain',
      byteSize: bytes.length,
      checksum: createHash('sha256').update(bytes).digest('hex'),
    };
  }

  /** Post with these files and record the post as delivered to the Community as `remote-7`. */
  function postDelivered(attachmentIds: string[]) {
    const posted = service.post(roomId, viewerOf(service, human.id), {
      authorId: human.id,
      text: 'zqxfilecanary the report',
      attachmentIds,
    });
    db.insert(communityOutbox)
      .values({
        id: 'outbox-1',
        communityRef: REF,
        remoteRoomId: REMOTE_ROOM,
        ownerAuthorId: human.id,
        localEntryId: posted.id,
        localParentEntryId: null,
        localAgentId: 'local-ana',
        attachmentIds: JSON.stringify(attachmentIds),
        idempotencyKey: 'key-1',
        state: 'confirmed',
        createdAt: '2026-09-29T00:00:00.000Z',
        expiresAt: '2026-09-29T00:05:00.000Z',
        remoteEntryId: 'remote-7',
        failure: null,
        attempts: 1,
        nextAttemptAt: '2026-09-29T00:00:00.000Z',
      })
      .run();
    return posted;
  }

  const fileOnDisk = (id: string, extension: string) =>
    path.join(dorkHome, 'rooms', roomId, 'attachments', `${id}.${extension}`);
  const exists = (file: string) =>
    stat(file).then(
      () => true,
      () => false
    );
  const target = { communityRef: REF, remoteRoomId: REMOTE_ROOM, ownerAuthorId: '' };

  // Purpose: a message removed on the Community takes its files with it here: the route answers
  // 404, the bytes are gone from disk, and the open window's revision carries no files. It fails
  // if the rows or the bytes are left behind, or the revision still lists the file.
  it('stops serving, and deletes, every file of a removed message', async () => {
    const report = await stage('report.txt', Buffer.from('zqxbytescanary secret'));
    const posted = postDelivered([report]);
    const before = await request(fixtureServer).get(`/api/rooms/${roomId}/attachments/${report}`);
    expect(before.status).toBe(200);

    pages.push({
      items: [remoteNow('This message was removed by the host.')],
      nextCursor: 'c1',
      hasMore: false,
    });
    await sync.sync({ ...target, ownerAuthorId: human.id }, {});

    const after = await request(fixtureServer).get(`/api/rooms/${roomId}/attachments/${report}`);
    expect(after.status).toBe(404);
    expect(await exists(fileOnDisk(report, 'txt'))).toBe(false);
    expect(rows.get(roomId, report)).toBeNull();
    const revision = published.find((event) => event.type === 'revision');
    expect(revision).toMatchObject({
      type: 'revision',
      entry: { id: posted.id, body: { text: 'This message was removed by the host.' } },
    });
    expect(revision?.type === 'revision' && revision.entry.attachments).toEqual([]);
  });

  const get = (id: string) => request(fixtureServer).get(`/api/rooms/${roomId}/attachments/${id}`);
  const fileRemoved = async (id: string, extension = 'txt') => {
    expect((await get(id)).status).toBe(404);
    expect(await exists(fileOnDisk(id, extension))).toBe(false);
  };
  const fileKept = async (id: string, extension = 'txt') => {
    expect((await get(id)).status).toBe(200);
    expect(await exists(fileOnDisk(id, extension))).toBe(true);
  };

  // Purpose (review probe 1): a message rewritten only because it mentioned an erased person
  // keeps its files on the Community, under the name the Community cleaned (`.env.example` became
  // `env.example`). The local file must stay. It fails with a name match, which deletes it.
  it('keeps a file the message still has, though the Community renamed it', async () => {
    const bytes = Buffer.from('API_URL=');
    const env = await stage('.env.example', bytes, 'community-env');
    postDelivered([env]);

    pages.push({
      items: [
        remoteNow('Ask @Erased member about the zqxfilecanary report', [
          onCommunity('community-env', 'env.example', bytes),
        ]),
      ],
      nextCursor: 'c1',
      hasMore: false,
    });
    await sync.sync({ ...target, ownerAuthorId: human.id }, {});

    await fileKept(env, 'example');
  });

  // Purpose (review probe 2): two files share a name and a size; the Community removes one. The
  // removed one goes and the other stays. It fails with a name+size match, which keeps the first
  // and deletes the wrong one.
  it('drops exactly the file the Community removed when two share a name and size', async () => {
    const secret = Buffer.from('SECRET');
    const open = Buffer.from('public');
    const first = await stage('shot.txt', secret, 'community-secret');
    const second = await stage('shot.txt', open, 'community-public');
    postDelivered([first, second]);

    pages.push({
      items: [
        remoteNow('zqxfilecanary the report', [onCommunity('community-public', 'shot.txt', open)]),
      ],
      nextCursor: 'c1',
      hasMore: false,
    });
    await sync.sync({ ...target, ownerAuthorId: human.id }, {});

    await fileRemoved(first);
    await fileKept(second);
  });

  // Purpose: a file delivered before ids were recorded is matched on its bytes' checksum, both
  // ways: the same two same-named files, one removed on the Community. It fails if legacy files
  // are matched by name, or all dropped, or all kept.
  it('matches a file delivered before ids were recorded on its checksum', async () => {
    const secret = Buffer.from('SECRET');
    const open = Buffer.from('public');
    const first = await stage('shot.txt', secret);
    const second = await stage('.shot.txt', open);
    postDelivered([first, second]);

    pages.push({
      items: [
        remoteNow('zqxfilecanary the report', [onCommunity('community-public', 'shot.txt', open)]),
      ],
      nextCursor: 'c1',
      hasMore: false,
    });
    await sync.sync({ ...target, ownerAuthorId: human.id }, {});

    await fileRemoved(first);
    await fileKept(second);
  });

  // Purpose: a legacy file with no id and no readable checksum is KEPT while the message still
  // has files on the Community: never delete on doubt. It fails if doubt deletes.
  it('keeps a legacy file it cannot identify while the message still has files', async () => {
    const legacy = await stage('notes.txt', Buffer.from('notes'));
    postDelivered([legacy]);
    vi.spyOn(store, 'get').mockResolvedValue(null);

    pages.push({
      items: [
        remoteNow('zqxfilecanary the report', [
          onCommunity('community-other', 'other.txt', Buffer.from('other')),
        ]),
      ],
      nextCursor: 'c1',
      hasMore: false,
    });
    await sync.sync({ ...target, ownerAuthorId: human.id }, {});

    vi.mocked(store.get).mockRestore();
    expect(rows.get(roomId, legacy)).not.toBeNull();
    expect(await exists(fileOnDisk(legacy, 'txt'))).toBe(true);
  });

  // Purpose: a file the page dropped that the plan did not foresee still has its bytes deleted
  // after the commit. It fails if the post-commit delete is removed.
  it('deletes the bytes of a dropped file the plan did not foresee', async () => {
    const report = await stage('report.txt', Buffer.from('zqxbytescanary secret'), 'community-r');
    postDelivered([report]);
    vi.spyOn(mirrors, 'plannedAttachmentDrops').mockReturnValueOnce([]);

    pages.push({
      items: [remoteNow('This message was deleted.')],
      nextCursor: 'c1',
      hasMore: false,
    });
    await sync.sync({ ...target, ownerAuthorId: human.id }, {});

    await fileRemoved(report);
    expect(rows.get(roomId, report)).toBeNull();
  });

  // Purpose: when the page cannot be applied after its bytes were deleted (the mirror was revoked
  // in between), the rows go too, rather than drawing a file that answers 404. It fails if they
  // are left behind.
  it('drops the rows of pre-deleted files when the page cannot be applied', async () => {
    const report = await stage('report.txt', Buffer.from('zqxbytescanary secret'), 'community-r');
    postDelivered([report]);
    vi.spyOn(mirrors, 'applyRedactions').mockReturnValueOnce(null);

    pages.push({
      items: [remoteNow('This message was deleted.')],
      nextCursor: 'c1',
      hasMore: false,
    });
    await sync.sync({ ...target, ownerAuthorId: human.id }, {});

    expect(await exists(fileOnDisk(report, 'txt'))).toBe(false);
    expect(rows.get(roomId, report)).toBeNull();
  });

  // Purpose: the bytes go BEFORE the page is recorded, so a stop in between leaves no file on disk
  // with nothing pointing at it, and the next sync finishes the page. It fails if the bytes are
  // only deleted after the commit.
  it('deletes the bytes before recording the page, and finishes it on the next sync', async () => {
    const report = await stage('report.txt', Buffer.from('zqxbytescanary secret'));
    postDelivered([report]);
    const apply = vi.spyOn(mirrors, 'applyRedactions').mockImplementationOnce(() => {
      throw new Error('the process stopped here');
    });
    const page = {
      items: [remoteNow('This message was deleted.')],
      nextCursor: 'c1',
      hasMore: false,
    };
    pages.push(page);
    await sync.sync({ ...target, ownerAuthorId: human.id }, {});

    expect(await exists(fileOnDisk(report, 'txt'))).toBe(false);
    expect(mirrors.redactionCursor(REF, REMOTE_ROOM, human.id)?.cursor).toBeNull();
    // The row is still there for a moment, but it has nothing to serve.
    expect(
      (await request(fixtureServer).get(`/api/rooms/${roomId}/attachments/${report}`)).status
    ).toBe(404);

    apply.mockRestore();
    pages.push(page);
    await sync.sync({ ...target, ownerAuthorId: human.id }, {});
    expect(rows.get(roomId, report)).toBeNull();
    expect(mirrors.redactionCursor(REF, REMOTE_ROOM, human.id)?.cursor).toBe('c1');
  });

  // Purpose: a large sync tells the room list once per room, not once per page.
  it('announces a room once per sync however many pages changed it', async () => {
    const files = [await stage('a.txt', Buffer.from('a'))];
    postDelivered(files);
    const fanOut = vi.spyOn(eventFanOut, 'broadcast');
    pages.push(
      { items: [remoteNow('This message was deleted.')], nextCursor: 'c1', hasMore: true },
      { items: [remoteNow('This message was deleted!')], nextCursor: 'c2', hasMore: true },
      { items: [remoteNow('This message was erased.')], nextCursor: 'c3', hasMore: false }
    );
    await sync.sync({ ...target, ownerAuthorId: human.id }, {});

    const updates = fanOut.mock.calls.filter(([name]) => name === 'room_updated');
    // The third argument is the room's audience (DOR-3243): members only.
    expect(updates).toEqual([['room_updated', { roomId }, expect.any(Function)]]);
    expect(published.filter((event) => event.type === 'revision')).toHaveLength(3);
  });

  // Purpose: what decides how the turns a post starts are held stays on the server. It fails if
  // the entries route answers with any of the post's storage-only columns.
  it('answers a room’s entries without the columns kept for holds', async () => {
    const posted = postDelivered([]);
    db.update(roomEntries)
      .set({
        writerSources: '[{"kind":"web","host":"example.com"}]',
        turnMarks: '{"outsider":true}',
        heldToDefault: true,
        sourceKey: 'import-key-1',
      })
      .where(eq(roomEntries.id, posted.id))
      .run();
    const res = await request(fixtureServer).get(`/api/rooms/${roomId}/entries`);
    expect(res.status).toBe(200);
    const text = JSON.stringify(res.body);
    expect(text).toContain(posted.id);
    expect(text).not.toMatch(/writerSources|turnMarks|heldToDefault|sourceKey|example\.com/);
  });

  // Purpose (spec `fewer-asks` §8.2.1): a Community change to a post's text widens what the post
  // passes on, and never narrows it. It fails if the edit replaces the row's sources or leaves
  // them as they were.
  it('keeps a post’s stored sources and adds unknown when the Community changes its text', async () => {
    const posted = postDelivered([await stage('a.txt', Buffer.from('a'))]);
    const sources = () =>
      db
        .select({ value: roomEntries.writerSources })
        .from(roomEntries)
        .where(eq(roomEntries.id, posted.id))
        .get()?.value;
    db.update(roomEntries)
      .set({ writerSources: '[{"kind":"web","host":"example.com"}]' })
      .where(eq(roomEntries.id, posted.id))
      .run();
    pages.push({
      items: [remoteNow('Edited on the Community.')],
      nextCursor: 'c1',
      hasMore: false,
    });
    await sync.sync({ ...target, ownerAuthorId: human.id }, {});
    expect(JSON.parse(sources()!)).toEqual([
      { kind: 'web', host: 'example.com' },
      { kind: 'unknown' },
    ]);
  });
});

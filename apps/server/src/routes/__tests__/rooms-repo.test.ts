import { MainRequestAdmission } from '../../services/core/lifecycle/main-request-admission.js';
/**
 * `POST /api/rooms/:id/repo` — giving a room files of its own, and who may.
 *
 * Driven through the REAL app mount, so the middleware in front of the route is
 * covered too, and against a real git binary on a temporary DorkOS home: the
 * claim "the room now has a repo" is only worth making if something checked the
 * disk.
 *
 * Seeded defects, each run and each red before the fix:
 *
 * - Dropping the operator gate turns "refuses a member agent" green→red: the
 *   agent gets 201 and a repo it asked itself for.
 * - Checking the operator gate BEFORE visibility reddens "an outsider agent
 *   gets the same 404 an unknown room gets" — it answers 403 and leaks that the
 *   room exists.
 * - Returning 201 unconditionally reddens the idempotence test.
 * - Ignoring `config.rooms.repo.enabled` reddens the switched-off test.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import { agents, type Db } from '@dorkos/db';
import { ROOM_REPO_CAP_DEFAULTS } from '@dorkos/shared/room-repo';

vi.mock('../../lib/boundary.js', () => ({
  validateBoundary: vi.fn(async (p: string) => p),
  validateBoundaryOrDorkHome: vi.fn(async (p: string) => p),
  getBoundary: vi.fn(() => '/mock/home'),
  initBoundary: vi.fn().mockResolvedValue('/mock/home'),
  isWithinBoundary: vi.fn().mockResolvedValue(true),
  BoundaryError: class BoundaryError extends Error {},
}));

let fakeRuntime: FakeAgentRuntime;

vi.mock('../../services/core/runtime-registry.js', () => ({
  runtimeRegistry: {
    computerRuntimeForAgentPath: () => undefined,
    getNativeSessionCwd: vi.fn(() => null),
    getDefault: vi.fn(() => fakeRuntime),
    get: vi.fn(() => fakeRuntime),
    getAllCapabilities: vi.fn(() => ({})),
    getDefaultType: vi.fn(() => 'fake'),
    has: vi.fn(() => true),
    listRuntimes: vi.fn(() => [fakeRuntime]),
  },
  RuntimeNotRegisteredError: class RuntimeNotRegisteredError extends Error {},
}));

vi.mock('../../services/core/tunnel-manager.js', () => ({
  tunnelManager: {
    status: { enabled: false, connected: false, url: null, port: null, startedAt: null },
  },
}));

vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn().mockReturnValue(null), set: vi.fn() },
}));

import { composedListener } from '../../http/__tests__/composed-listener.js';
import {
  createRoomSubsystem,
  setRoomMergeService,
  setRoomRepoService,
  setRoomService,
} from '../../services/rooms/index.js';
import {
  RoomMergeService,
  RoomRepoMutex,
  RoomRepoService,
  RoomRepoStore,
  RoomWorktreeManager,
} from '../../services/rooms/repo/index.js';
import { setReadCursorService } from '../../services/core/read-cursor-service.js';
import { readOwnerAccount } from '../../services/core/auth/index.js';
import {
  initAgentIdentityService,
  resetAgentIdentityService,
} from '../../services/core/agent-identity/agent-identity-service.js';
import { runGit } from '../../services/rooms/repo/room-repo-git.js';
import { viewerOf } from '../../services/rooms/__tests__/room-viewers.js';

/** Run git in a room's repo with that room's home as the discovery ceiling. */
function gitInRepo(args: string[], store: RoomRepoStore, roomId: string): Promise<string> {
  return runGit(args, store.repoPath(roomId), store.homeDir(roomId));
}

const admission = new MainRequestAdmission();
const testServer = listeningServer(composedListener(admission));

const ANA_PATH = '/agents/ana';

/** Register an agent so a room can resolve it by directory. */
function registerAgent(db: Db, name: string, projectPath: string): void {
  const now = new Date().toISOString();
  db.insert(agents)
    .values({
      id: `ULID_${name.toUpperCase()}`,
      name,
      displayName: name[0].toUpperCase() + name.slice(1),
      runtime: 'claude-code',
      projectPath,
      behaviorJson: '{"responseMode":"always"}',
      registeredAt: now,
      updatedAt: now,
    })
    .run();
}

describe('POST /api/rooms/:id/repo', () => {
  let db: Db;
  let dorkHome: string;
  let store: RoomRepoStore;
  let enabled: boolean;

  beforeEach(async () => {
    fakeRuntime = new FakeAgentRuntime();
    vi.clearAllMocks();
    resetAgentIdentityService();
    db = createTestDb();
    dorkHome = await mkdtemp(path.join(tmpdir(), 'dorkos-rooms-repo-route-'));
    enabled = true;
    registerAgent(db, 'ana', ANA_PATH);
    const rooms = createRoomSubsystem({ db });
    setRoomService(rooms.service);
    setReadCursorService(rooms.readCursors);
    store = new RoomRepoStore(db, dorkHome);
    setRoomRepoService(
      new RoomRepoService({
        store,
        mutex: new RoomRepoMutex(),
        queueWaitMs: () => 5000,
        enabled: () => enabled,
        getRoom: (roomId, viewerAuthorId) =>
          rooms.service.getRoom(roomId, viewerOf(rooms.service, viewerAuthorId)),
        isOwnerAuthor: (authorId) =>
          rooms.authors.isOwner(authorId, readOwnerAccount()?.id ?? null),
        operatorGitName: () => 'Dorian',
        getAuthor: (authorId) => rooms.authors.getById(authorId),
        pinRoomMd: () => {},
        caps: () => ({ ...ROOM_REPO_CAP_DEFAULTS }),
        maxRoomMdBytes: () => ROOM_REPO_CAP_DEFAULTS.maxRoomMdBytes,
      })
    );
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    resetAgentIdentityService();
    await rm(dorkHome, { recursive: true, force: true });
  });

  /**
   * A channel with Ana on the roster and no files yet: made while room files
   * are off, as every room from before DOR-2112 was, so the button is what
   * gives it some.
   */
  async function channel(): Promise<string> {
    enabled = false;
    const created = await request(testServer)
      .post('/api/rooms')
      .send({ kind: 'channel', title: 'Release train', agentPaths: [ANA_PATH] });
    enabled = true;
    expect(created.status).toBe(201);
    return created.body.id as string;
  }

  it('gives the room a repo when the operator asks', async () => {
    const roomId = await channel();

    const res = await request(testServer).post(`/api/rooms/${roomId}/repo`);

    expect(res.status).toBe(201);
    expect(res.body.repo).toMatchObject({ roomId, mode: 'owned', defaultBranch: 'main' });
    // And it is really there, on main, with a first commit.
    expect(await gitInRepo(['rev-parse', '--abbrev-ref', 'HEAD'], store, roomId)).toBe('main');
    expect(await gitInRepo(['ls-files'], store, roomId)).toBe('ROOM.md');
    expect(existsSync(store.sidecarPath(roomId))).toBe(true);

    const history = await request(testServer).get(`/api/rooms/${roomId}/entries`);
    expect(history.status).toBe(200);
    expect(history.body.entries).toEqual([
      expect.objectContaining({
        kind: 'notice',
        body: expect.objectContaining({
          text: 'You set up files for this room.',
          notice: 'files_set_up',
        }),
      }),
    ]);
  });

  it('refuses an archived room and writes nothing', async () => {
    const roomId = await channel();
    const archived = await request(testServer)
      .patch(`/api/rooms/${roomId}`)
      .send({ archived: true });
    expect(archived.status).toBe(200);

    const res = await request(testServer).post(`/api/rooms/${roomId}/repo`);

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('room_archived');
    expect(existsSync(store.homeDir(roomId))).toBe(false);
  });

  it('answers 409 with the binding it already had, and makes no second commit', async () => {
    const roomId = await channel();
    const first = await request(testServer).post(`/api/rooms/${roomId}/repo`);
    const head = await gitInRepo(['rev-parse', 'HEAD'], store, roomId);

    const second = await request(testServer).post(`/api/rooms/${roomId}/repo`);

    expect(second.status).toBe(409);
    expect(second.body.code).toBe('room_repo_exists');
    expect(second.body.repo).toEqual(first.body.repo);
    expect(await gitInRepo(['rev-parse', 'HEAD'], store, roomId)).toBe(head);
  });

  it('lets a member agent set up files, under its own name and nobody else’s', async () => {
    const roomId = await channel();
    const identity = initAgentIdentityService(db);
    const token = await identity.mint({ agentPath: ANA_PATH, displayName: 'Ana' });

    const res = await request(testServer)
      .post(`/api/rooms/${roomId}/repo`)
      .set('X-DorkOS-Agent', token);

    expect(res.status).toBe(201);
    // The commit is Ana's: `log` would say the operator's name if the setup borrowed it.
    expect(await gitInRepo(['log', '--format=%an'], store, roomId)).toBe('Ana');
    expect(await gitInRepo(['log', '--format=%ae'], store, roomId)).not.toBe(
      'operator@dorkos.local'
    );
    const history = await request(testServer).get(`/api/rooms/${roomId}/entries`);
    expect(history.body.entries).toEqual([
      expect.objectContaining({
        kind: 'notice',
        body: expect.objectContaining({
          text: 'Ana set up files for this room.',
          notice: 'files_set_up',
        }),
      }),
    ]);

    // Asking again changes nothing and says nothing new.
    const again = await request(testServer)
      .post(`/api/rooms/${roomId}/repo`)
      .set('X-DorkOS-Agent', token);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('room_repo_exists');
    const after = await request(testServer).get(`/api/rooms/${roomId}/entries`);
    expect(after.body.entries).toHaveLength(1);
  });

  it('refuses a member agent while room files are switched off', async () => {
    const roomId = await channel();
    enabled = false;
    const identity = initAgentIdentityService(db);
    const token = await identity.mint({ agentPath: ANA_PATH, displayName: 'Ana' });

    const res = await request(testServer)
      .post(`/api/rooms/${roomId}/repo`)
      .set('X-DorkOS-Agent', token);

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('room_repos_disabled');
    expect(existsSync(store.homeDir(roomId))).toBe(false);
  });

  it('refuses a member agent in an archived room', async () => {
    const roomId = await channel();
    const identity = initAgentIdentityService(db);
    const token = await identity.mint({ agentPath: ANA_PATH, displayName: 'Ana' });
    await request(testServer).patch(`/api/rooms/${roomId}`).send({ archived: true });

    const res = await request(testServer)
      .post(`/api/rooms/${roomId}/repo`)
      .set('X-DorkOS-Agent', token);

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('room_archived');
    expect(existsSync(store.homeDir(roomId))).toBe(false);
  });

  it('answers an outsider agent the same 404 an unknown room gets', async () => {
    const roomId = await channel();
    const identity = initAgentIdentityService(db);
    const token = await identity.mint({
      agentPath: '/agents/outsider',
      displayName: 'Outsider',
    });

    const known = await request(testServer)
      .post(`/api/rooms/${roomId}/repo`)
      .set('X-DorkOS-Agent', token);
    const unknown = await request(testServer)
      .post('/api/rooms/01NOSUCHROOM/repo')
      .set('X-DorkOS-Agent', token);

    expect(known.status).toBe(404);
    expect(known.body.code).toBe('room_not_found');
    expect(unknown.status).toBe(404);
    expect(unknown.body.code).toBe('room_not_found');
  });

  it('refuses a token this machine cannot verify, before any room is looked up', async () => {
    const roomId = await channel();

    const res = await request(testServer)
      .post(`/api/rooms/${roomId}/repo`)
      .set('X-DorkOS-Agent', 'not-a-real-token');

    expect(res.status).toBe(401);
    expect(res.body.code).toBe('agent_identity_unverified');
  });

  it('answers 404 for a room that does not exist', async () => {
    const res = await request(testServer).post('/api/rooms/01NOSUCHROOM/repo');
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('room_not_found');
  });

  it('is not available while config.rooms.repo.enabled is off, and writes nothing', async () => {
    const roomId = await channel();
    enabled = false;

    const res = await request(testServer).post(`/api/rooms/${roomId}/repo`);

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('room_repos_disabled');
    expect(existsSync(store.homeDir(roomId))).toBe(false);
  });

  it('says plainly that git is missing, rather than answering 500', async () => {
    // git is looked up on PATH, so an empty PATH is a machine without it. The
    // request was well formed and nothing is broken — a program is missing, and
    // the person can install it. A 500 would say the opposite.
    const roomId = await channel();
    // `vi.stubEnv` rather than assigning `process.env.PATH`: vitest unwinds it
    // even if the request throws, and an escaped empty PATH would break every
    // later test in this worker that spawns anything.
    vi.stubEnv('PATH', '');
    let res;
    try {
      res = await request(testServer).post(`/api/rooms/${roomId}/repo`);
    } finally {
      vi.unstubAllEnvs();
    }

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('room_repo_git_unavailable');
    expect(res.body.detail).toContain('git');
    expect(store.getRow(roomId)).toBeNull();
  });

  describe('a room the person opens starts with files (DOR-2112)', () => {
    it('gives a new channel its repo and ROOM.md before the create answers', async () => {
      const created = await request(testServer)
        .post('/api/rooms')
        .send({ kind: 'channel', title: 'Launch notes', agentPaths: [ANA_PATH] });

      expect(created.status).toBe(201);
      const roomId = created.body.id as string;
      expect(await gitInRepo(['ls-files'], store, roomId)).toBe('ROOM.md');
      expect(await gitInRepo(['log', '--format=%an'], store, roomId)).toBe('Dorian');
      // The button now has nothing to do.
      expect((await request(testServer).post(`/api/rooms/${roomId}/repo`)).status).toBe(409);
      // No "set up files" line in a room nobody has spoken in yet.
      const history = await request(testServer).get(`/api/rooms/${roomId}/entries`);
      expect(history.body.entries).toEqual([]);
    });

    it('still opens the room, with no files, while room files are switched off', async () => {
      enabled = false;
      const created = await request(testServer)
        .post('/api/rooms')
        .send({ kind: 'channel', title: 'Launch notes', agentPaths: [ANA_PATH] });

      expect(created.status).toBe(201);
      const roomId = created.body.id as string;
      expect(existsSync(store.homeDir(roomId))).toBe(false);
      expect(store.getRow(roomId)).toBeNull();
    });

    it('still opens the room when git is missing', async () => {
      vi.stubEnv('PATH', '');
      let created;
      try {
        created = await request(testServer)
          .post('/api/rooms')
          .send({ kind: 'channel', title: 'Launch notes', agentPaths: [ANA_PATH] });
      } finally {
        vi.unstubAllEnvs();
      }

      expect(created.status).toBe(201);
      expect(store.getRow(created.body.id as string)).toBeNull();
    });

    it('gives no files to a room an agent opens', async () => {
      const identity = initAgentIdentityService(db);
      const token = await identity.mint({ agentPath: ANA_PATH, displayName: 'Ana' });

      const created = await request(testServer)
        .post('/api/rooms')
        .set('X-DorkOS-Agent', token)
        .send({ kind: 'channel', title: 'Ana’s room', agentPaths: [] });

      expect(created.status).toBe(201);
      const roomId = created.body.id as string;
      expect(existsSync(store.homeDir(roomId))).toBe(false);
      expect(store.getRow(roomId)).toBeNull();
    });

    it('never gives files to a room that already existed', async () => {
      // A DM is idempotent on its members: opening it again answers 200 with the
      // same room, and that room is left exactly as it was.
      const open = () =>
        request(testServer)
          .post('/api/rooms')
          .send({ kind: 'dm', title: 'Ana', agentPaths: [ANA_PATH] });
      const first = await open();
      expect(first.status).toBe(201);
      const again = await open();
      expect(again.status).toBe(200);
      expect(again.body.id).toBe(first.body.id);
      expect(existsSync(store.homeDir(first.body.id as string))).toBe(false);
    });
  });

  it('leaves every other room path behaving exactly as it does today', async () => {
    // The additive claim, stated as a test: a room with no repo posts, reads and
    // lists the same whether the feature is on or off.
    const roomId = await channel();
    for (const flag of [true, false]) {
      enabled = flag;
      const posted = await request(testServer)
        .post(`/api/rooms/${roomId}/entries`)
        .send({ text: `hello ${flag}` });
      expect(posted.status).toBe(202);
      const read = await request(testServer).get(`/api/rooms/${roomId}`);
      expect(read.status).toBe(200);
      expect(read.body).not.toHaveProperty('repo');
    }
  });
});

/**
 * `GET /api/rooms/:id/repo/status` and `POST /api/rooms/:id/repo/merge` — the
 * HTTP half of spec §3.6.
 *
 * The tool is the agent's door and these two are the person's. They exist
 * because the tool cannot serve her: spec §5 Q2 puts the OWNER on the list of
 * who may merge, and the owner has no branch of her own, so she names one — and
 * the explorer's pending-work badges need the status over HTTP rather than over
 * MCP.
 *
 * Both go through the SAME service the tools do, which is what these tests are
 * really pinning: one queue, one set of refusals, one merge entry, whichever
 * door the request came through.
 */
describe('the room repo routes', () => {
  let db: Db;
  let dorkHome: string;
  let store: RoomRepoStore;
  let rooms: ReturnType<typeof createRoomSubsystem>;
  /** The SAME manager the merge service holds, so a test works where a turn would. */
  let roomWorktrees: RoomWorktreeManager;
  /** Whether rooms may have files; only ever switched off to make a plain room. */
  let filesOn: boolean;

  beforeEach(async () => {
    fakeRuntime = new FakeAgentRuntime();
    vi.clearAllMocks();
    resetAgentIdentityService();
    db = createTestDb();
    dorkHome = await mkdtemp(path.join(tmpdir(), 'dorkos-rooms-merge-route-'));
    registerAgent(db, 'ana', ANA_PATH);
    filesOn = true;
    rooms = createRoomSubsystem({ db });
    setRoomService(rooms.service);
    setReadCursorService(rooms.readCursors);
    store = new RoomRepoStore(db, dorkHome);
    const mutex = new RoomRepoMutex();
    const repoService = new RoomRepoService({
      store,
      mutex,
      queueWaitMs: () => 5000,
      enabled: () => filesOn,
      getRoom: (roomId, viewerAuthorId) =>
        rooms.service.getRoom(roomId, viewerOf(rooms.service, viewerAuthorId)),
      isOwnerAuthor: (authorId) => rooms.authors.isOwner(authorId, readOwnerAccount()?.id ?? null),
      operatorGitName: () => 'Dorian',
      getAuthor: () => null,
      pinRoomMd: () => {},
      caps: () => ({ ...ROOM_REPO_CAP_DEFAULTS }),
      maxRoomMdBytes: () => ROOM_REPO_CAP_DEFAULTS.maxRoomMdBytes,
    });
    setRoomRepoService(repoService);
    roomWorktrees = new RoomWorktreeManager({
      store,
      hasRepo: (roomId) => repoService.hasRepo(roomId),
      listStrandedWorktrees: (roomId) => repoService.listStrandedWorktrees(roomId),
      reapAfterDays: () => 14,
      busyAgentPaths: () => rooms.service.listBusyAgentPaths(),
    });
    setRoomMergeService(
      new RoomMergeService({
        store,
        mutex,
        enabled: () => true,
        mergeQueueWaitMs: () => 5000,
        requireMembership: (roomId, authorId) =>
          rooms.service.requireMembership(roomId, viewerOf(rooms.service, authorId)),
        listAgentMembers: (roomId) => rooms.service.listAgentMembers(roomId),
        listStrandedWorktrees: (roomId) => repoService.listStrandedWorktrees(roomId),
        announce: (roomId, input) => rooms.service.postMergeEvent(roomId, input),
        isOwnerAuthor: (authorId) =>
          rooms.authors.isOwner(authorId, readOwnerAccount()?.id ?? null),
      })
    );
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    resetAgentIdentityService();
    await rm(dorkHome, { recursive: true, force: true });
  });

  /**
   * A channel with Ana on the roster, with files of its own: the person opened
   * it, so it starts with them (DOR-2112).
   */
  async function projectRoom(): Promise<string> {
    const created = await request(testServer)
      .post('/api/rooms')
      .send({ kind: 'channel', title: 'Release train', agentPaths: [ANA_PATH] });
    expect(created.status).toBe(201);
    const roomId = created.body.id as string;
    expect(await gitInRepo(['ls-files'], store, roomId)).toBe('ROOM.md');
    return roomId;
  }

  it('answers the status of a room with files', async () => {
    const roomId = await projectRoom();
    const res = await request(testServer).get(`/api/rooms/${roomId}/repo/status`);

    expect(res.status).toBe(200);
    expect(res.body.mainCommit).toMatch(/^[0-9a-f]{40}$/);
    // Ana has never worked here, so she has no branch to report yet — an empty
    // list rather than a row full of zeroes.
    expect(res.body.branches).toEqual([]);
    expect(res.body.strandedWorktrees).toEqual([]);
    expect(res.body.size.maxRepoBytes).toBe(ROOM_REPO_CAP_DEFAULTS.maxRepoBytes);
  });

  it('tells a room without files that it has none, on both routes', async () => {
    filesOn = false;
    const created = await request(testServer)
      .post('/api/rooms')
      .send({ kind: 'channel', title: 'Plain', agentPaths: [ANA_PATH] });
    filesOn = true;
    const roomId = created.body.id as string;

    const status = await request(testServer).get(`/api/rooms/${roomId}/repo/status`);
    expect(status.status).toBe(409);
    expect(status.body.code).toBe('conflict');

    const merged = await request(testServer)
      .post(`/api/rooms/${roomId}/repo/merge`)
      .send({ summary: 'anything' });
    expect(merged.status).toBe(409);
    expect(merged.body.code).toBe('conflict');
  });

  it('answers an unknown room the way reading one does', async () => {
    const res = await request(testServer)
      .post('/api/rooms/01NOSUCHROOMAAAAAAAAAAAAAA/repo/merge')
      .send({ summary: 'anything' });
    expect(res.status).toBe(404);
  });

  it('refuses a merge with nothing to say', async () => {
    const roomId = await projectRoom();
    const res = await request(testServer)
      .post(`/api/rooms/${roomId}/repo/merge`)
      .send({ summary: '' });
    // The route's own validation, before any git runs: a merge nobody can read
    // a summary of is a line in the room that says nothing.
    expect(res.status).toBe(400);
  });

  it('lands an agent’s work when the operator names its working copy, and says so once', async () => {
    const roomId = await projectRoom();
    // Ana works, exactly as a room turn would: in her own standing worktree,
    // committing there. The server never writes in it.
    const tree = await roomWorktrees.ensureWorktree(roomId, ANA_PATH, 'Ana');
    const ceiling = store.homeDir(roomId);
    await writeFile(path.join(tree.path, 'checklist.md'), 'one\n', 'utf-8');
    await runGit(['add', '--all'], tree.path, ceiling);
    await runGit(
      [
        '-c',
        'user.name=Ana',
        '-c',
        'user.email=ana@dorkos.local',
        'commit',
        '-q',
        '-m',
        'checklist',
      ],
      tree.path,
      ceiling
    );

    const res = await request(testServer)
      .post(`/api/rooms/${roomId}/repo/merge`)
      .send({ summary: 'Add the deploy checklist', worktree: tree.slug });

    expect(res.status).toBe(200);
    expect(res.body.files).toBe(1);
    expect(res.body.commit).toBe(await gitInRepo(['rev-parse', 'HEAD'], store, roomId));
    expect(existsSync(path.join(store.repoPath(roomId), 'checklist.md'))).toBe(true);

    // One line in the room, in the room's own voice, about Ana.
    const log = await request(testServer).get(`/api/rooms/${roomId}/entries`);
    const merges = (log.body.entries as { body: { merge?: unknown; text: string } }[]).filter(
      (entry) => entry.body.merge !== undefined
    );
    expect(merges).toHaveLength(1);
    expect(merges[0]?.body.text).toContain('Ana merged: Add the deploy checklist');
  });
  describe('dirty main — the pause, and the way out (spec §3.10)', () => {
    /** Edit the room's own copy the way a person with a terminal would. */
    async function editByHand(roomId: string, name: string, body: string): Promise<void> {
      await writeFile(path.join(store.repoPath(roomId), name), body, 'utf-8');
    }

    it('reports what is different, stops every write, and starts again once it is dealt with', async () => {
      const roomId = await projectRoom();
      // Ana has work ready to merge, so the pause is stopping something real.
      const tree = await roomWorktrees.ensureWorktree(roomId, ANA_PATH, 'Ana');
      const ceiling = store.homeDir(roomId);
      await writeFile(path.join(tree.path, 'checklist.md'), 'one\n', 'utf-8');
      await runGit(['add', '--all'], tree.path, ceiling);
      await runGit(
        [
          '-c',
          'user.name=Ana',
          '-c',
          'user.email=ana@dorkos.local',
          'commit',
          '-q',
          '-m',
          'checklist',
        ],
        tree.path,
        ceiling
      );

      await editByHand(roomId, 'stray.md', 'typed straight into the folder\n');

      // The warning: what is different, named, so a person can act on it.
      const paused = await request(testServer).get(`/api/rooms/${roomId}/repo/status`);
      expect(paused.status).toBe(200);
      expect(paused.body.main).toMatchObject({ branch: 'main', dirty: true, strayCount: 1 });
      expect(paused.body.main.strays).toEqual([{ path: 'stray.md', kind: 'untracked' }]);

      // And the pause itself, on the merge.
      const refused = await request(testServer)
        .post(`/api/rooms/${roomId}/repo/merge`)
        .send({ summary: 'Add the deploy checklist', worktree: tree.slug });
      expect(refused.status).toBe(409);
      expect(refused.body.code).toBe('main_checkout_dirty');

      // The way out: throw away the change nobody wanted, by name.
      const repaired = await request(testServer)
        .post(`/api/rooms/${roomId}/repo/main/repair`)
        .send({ action: 'discard', paths: ['stray.md'] });
      expect(repaired.status).toBe(200);
      expect(repaired.body).toMatchObject({ action: 'discard', paths: 1, clean: true });

      // And the room is working again — the merge that was refused now lands.
      const merged = await request(testServer)
        .post(`/api/rooms/${roomId}/repo/merge`)
        .send({ summary: 'Add the deploy checklist', worktree: tree.slug });
      expect(merged.status).toBe(200);
      const clear = await request(testServer).get(`/api/rooms/${roomId}/repo/status`);
      expect(clear.body.main).toMatchObject({ dirty: false, strayCount: 0, strays: [] });
    });

    it('keeping the changes moves main, so the ordinary sync rule takes over', async () => {
      // Worth pinning, because it is the one thing about `commit` that
      // surprises: it ends the pause by making a commit, and a commit on main
      // is a commit every agent's branch is now behind. That is not a failure
      // of the repair — it is the room's normal rule, and the refusal changes
      // from "somebody wrote in here" to "sync first", which is a refusal the
      // agent knows what to do with.
      const roomId = await projectRoom();
      const tree = await roomWorktrees.ensureWorktree(roomId, ANA_PATH, 'Ana');
      const ceiling = store.homeDir(roomId);
      await writeFile(path.join(tree.path, 'checklist.md'), 'one\n', 'utf-8');
      await runGit(['add', '--all'], tree.path, ceiling);
      await runGit(
        [
          '-c',
          'user.name=Ana',
          '-c',
          'user.email=ana@dorkos.local',
          'commit',
          '-q',
          '-m',
          'checklist',
        ],
        tree.path,
        ceiling
      );
      await editByHand(roomId, 'stray.md', 'typed straight into the folder\n');

      const repaired = await request(testServer)
        .post(`/api/rooms/${roomId}/repo/main/repair`)
        .send({ action: 'commit' });
      expect(repaired.body).toMatchObject({ action: 'commit', paths: 1, clean: true });
      // Their work was kept, which is the whole point of the other answer.
      expect(existsSync(path.join(store.repoPath(roomId), 'stray.md'))).toBe(true);

      const merged = await request(testServer)
        .post(`/api/rooms/${roomId}/repo/merge`)
        .send({ summary: 'Add the deploy checklist', worktree: tree.slug });
      expect(merged.status).toBe(409);
      expect(merged.body.code).toBe('conflict');
    });

    it('discards only what the operator named', async () => {
      const roomId = await projectRoom();
      await editByHand(roomId, 'throw-away.md', 'not wanted\n');
      await editByHand(roomId, 'keep.md', 'wanted\n');

      const res = await request(testServer)
        .post(`/api/rooms/${roomId}/repo/main/repair`)
        .send({ action: 'discard', paths: ['throw-away.md'] });

      expect(res.status).toBe(200);
      // Half-dealt-with is a legitimate outcome, and the answer says so rather
      // than implying merges have resumed.
      expect(res.body).toMatchObject({ action: 'discard', paths: 1, clean: false });
      expect(existsSync(path.join(store.repoPath(roomId), 'throw-away.md'))).toBe(false);
      expect(existsSync(path.join(store.repoPath(roomId), 'keep.md'))).toBe(true);
    });

    it('refuses an agent, and refuses a discard of nothing', async () => {
      const roomId = await projectRoom();
      await editByHand(roomId, 'stray.md', 'x\n');
      const token = await initAgentIdentityService(db).mint({
        agentPath: ANA_PATH,
        displayName: 'Ana',
      });

      const asAgent = await request(testServer)
        .post(`/api/rooms/${roomId}/repo/main/repair`)
        .set('X-DorkOS-Agent', token)
        .send({ action: 'commit' });
      expect(asAgent.status).toBe(403);
      expect(asAgent.body.code).toBe('operator_only');

      // "Discard nothing" is not an action, and the schema says so before any
      // git runs.
      const empty = await request(testServer)
        .post(`/api/rooms/${roomId}/repo/main/repair`)
        .send({ action: 'discard', paths: [] });
      expect(empty.status).toBe(400);

      // Neither attempt touched it.
      expect(existsSync(path.join(store.repoPath(roomId), 'stray.md'))).toBe(true);
    });
  });
});

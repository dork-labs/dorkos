/**
 * A person's writes to a room's files on the capability mount: `rooms.save_file`,
 * `rooms.update_file`, `rooms.delete_file`, `rooms.create_file_from_attachment` and
 * `rooms.repair_files` answer every caller what their hand routes did, on the REST path and on
 * `/invoke`, over a real git repository.
 *
 * The hand routes are kept word for word in `room-file-writes-hand-routes.ts`, and each row
 * compares status, code, sentence and body across the three doors.
 *
 * @vitest-environment node
 */
import { appendFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import { ROOM_REPO_CAP_DEFAULTS } from '@dorkos/shared/room-repo';
import type { Test } from '@dorkos/test-utils/supertest';
import { composeRegistry, type CapabilityDomain } from '../../services/core/capabilities/index.js';
import { CapabilityGateRefusal } from '../../services/core/capabilities/tier-enforcement.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import {
  getRoomFileEditor,
  getRoomRepoService,
  getRoomService,
  setRoomAttachmentStores,
  setRoomFileEditor,
  setRoomRepoService,
} from '../../services/rooms/index.js';
import {
  RoomFileEditor,
  RoomFilesService,
  RoomRepoMutex,
  RoomRepoService,
  RoomRepoStore,
} from '../../services/rooms/repo/index.js';
import { runGit } from '../../services/rooms/repo/room-repo-git.js';
import { AttachmentRowStore } from '../../services/rooms/attachments/attachment-row-store.js';
import { LocalRoomAttachmentStore } from '../../services/rooms/attachments/local-room-attachment-store.js';
import { RoomError } from '../../services/rooms/room-errors.js';
import { roomFileWriteDoors } from '../../services/rooms/doors/room-file-write-doors.js';
import { readOwnerAccount } from '../../services/core/auth/index.js';
import { agentComputerRouteRefusal } from '../../services/core/agent-computer/agent-writes.js';
import { AuditLog } from '../../services/record/audit/audit-log.js';
import { AccountIds } from '../../services/record/audit/account-ids.js';
import {
  initAuditTrail,
  recordAudit,
  resetAuditTrail,
} from '../../services/record/audit/audit-trail.js';
import { viewerOf } from '../../services/rooms/__tests__/room-viewers.js';
import { env } from '../../env.js';
import { logger } from '../../lib/logger.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';
import { ANA_PATH, roomAuthorInstall, type CallerKind } from './room-author-harness.js';
import { deletedHandRoutes } from './room-file-writes-hand-routes.js';

// Each door's own answer to a key is what is compared, so the key reaches every chat.
beforeEach(() => {
  everyKeyReachesAll();
  // Hundreds of refusals: the request log would bury a failure.
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined as never);
});
afterEach(() => {
  installProgramReach(null);
  vi.restoreAllMocks();
});

/** What the capability registry and its doors logged. */
const registryLog = { ...noopLogger, debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

let registry: ReturnType<typeof composeRegistry>;

function groups() {
  const domains: CapabilityDomain[] = [{ name: 'rooms', capabilities: roomFileWriteDoors }];
  registry = composeRegistry(domains, {
    logger: registryLog,
    roomDeps: { rooms: getRoomService() } as never,
    roomControlAudit: recordAudit,
  });
  return [
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: domains.flatMap((domain) => domain.capabilities),
      }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
    { path: '/api/twin', routes: deletedHandRoutes() },
  ];
}
const install = roomAuthorInstall(groups);

/** The five writes: their method, their path under the room, and the capability. */
const WRITES = {
  save: ['put', 'files/content', 'rooms.save_file'],
  move: ['patch', 'files', 'rooms.update_file'],
  delete: ['delete', 'files', 'rooms.delete_file'],
  keep: ['post', 'files/from-attachment', 'rooms.create_file_from_attachment'],
  repair: ['post', 'repo/main/repair', 'rooms.repair_files'],
} as const;
type Write = keyof typeof WRITES;
const EVERY_WRITE = Object.keys(WRITES) as Write[];

const ROWS = [
  'owner',
  'person, login off',
  'agent seat',
  'program key',
  'program key, login off',
  'unverified',
  'revoked agent',
  'unregistered agent',
] as const;
type Row = (typeof ROWS)[number] | 'network';
const KIND: Partial<Record<Row, CallerKind>> = {
  owner: 'person, login on',
  'person, login off': 'person, login off',
  'agent seat': 'verified agent',
  'program key': 'program key',
  network: 'network',
  unverified: 'unverified token',
};
type Method = 'put' | 'patch' | 'delete' | 'post';

function ask(row: Row, method: Method, url: string): Test {
  if (row === 'revoked agent') return install.asRevokedAgent(method, url);
  if (row === 'unregistered agent') return install.asUnregisteredAgent(method, url);
  if (row === 'program key, login off') return install.asProgramKeyLoginOff(method, url);
  return install.as(KIND[row]!, method, url);
}

type Door = 'hand' | 'rest' | 'invoke';
const DOORS: Door[] = ['hand', 'rest', 'invoke'];

/** One write through one door: everything the caller is told. */
async function through(door: Door, row: Row, write: Write, roomId: string, input: object) {
  const [method, route, id] = WRITES[write];
  let req: Test;
  if (door === 'invoke') {
    req = ask(row, 'post', `/api/capabilities/${id}/invoke`).send({ roomId, ...input });
  } else {
    req = ask(row, method, `/api/${door === 'hand' ? 'twin' : 'rooms'}/${roomId}/${route}`);
    req = write === 'delete' ? req.query(input) : req.send(input);
  }
  const res = await req;
  return { status: res.status, body: res.body };
}

/** The same write through all three doors, one after another. */
async function threeDoors(row: Row, write: Write, roomId: string, input: object) {
  const hand = await through('hand', row, write, roomId, input);
  const rest = await through('rest', row, write, roomId, input);
  const invoke = await through('invoke', row, write, roomId, input);
  return { hand, rest, invoke };
}

/** A file posted on a message in room A. */
const ATTACHMENT = '01MADEUPATTACHMENT00000000';
/** Room A: the owner and Ana's seat. B: the owner only. Plain: no files. Unsafe: its git settings name a program. */
const rooms = { A: '', B: '', plain: '', unsafe: '' };
let store: RoomRepoStore;
let audit: AuditLog;

const git = (roomId: string, args: string[]) =>
  runGit(args, store.repoPath(roomId), store.homeDir(roomId));
const head = (roomId: string) => git(roomId, ['rev-parse', 'HEAD']);

beforeAll(async () => {
  const { db, home } = install.stores();
  const service = getRoomService();
  const owner = service.authorRegistry.bindOwner(readOwnerAccount()!.id).id;
  audit = new AuditLog(db);
  initAuditTrail({
    log: audit,
    accounts: new AccountIds({ db, installId: 'test', readOwnerAccount: () => null }),
  });
  store = new RoomRepoStore(db, home);
  const mutex = new RoomRepoMutex();
  const repos = new RoomRepoService({
    store,
    mutex,
    queueWaitMs: () => 5000,
    enabled: () => true,
    getRoom: (roomId, viewer) => service.getRoom(roomId, viewer),
    isOwnerAuthor: (id) => service.authorRegistry.isOwner(id, readOwnerAccount()?.id ?? null),
    operatorGitName: () => 'Dalton',
    getAuthor: () => null,
    pinRoomMd: () => {},
    caps: () => ({ ...ROOM_REPO_CAP_DEFAULTS }),
    maxRoomMdBytes: () => ROOM_REPO_CAP_DEFAULTS.maxRoomMdBytes,
  });
  setRoomRepoService(repos);
  setRoomFileEditor(
    new RoomFileEditor({
      store,
      mutex,
      enabled: () => true,
      queueWaitMs: () => 5000,
      assertCanWriteFiles: (id, viewer) => service.assertCanWriteFiles(id, viewer),
      operatorGitName: () => 'Dalton',
      personName: () => null,
      announce: (roomId, input) => service.postFileChangeEvent(roomId, input),
      uploadStagingRoot: () => path.join(home, '.temp', 'room-uploads'),
      files: new RoomFilesService({
        store,
        hasRepo: (roomId) => repos.hasRepo(roomId),
        maxFileBytes: () => ROOM_REPO_CAP_DEFAULTS.maxFileBytes,
      }),
    })
  );
  const attachments = new LocalRoomAttachmentStore(home);
  const rows = new AttachmentRowStore(db);
  setRoomAttachmentStores({ attachments, rows });

  for (const name of Object.keys(rooms) as (keyof typeof rooms)[]) {
    rooms[name] = service.createRoom(
      { kind: 'channel', title: name, members: [], agentPaths: name === 'B' ? [] : [ANA_PATH] },
      viewerOf(service, owner)
    ).id;
    if (name !== 'plain') await repos.enable(rooms[name], viewerOf(service, owner));
  }
  await appendFile(
    path.join(store.repoPath(rooms.unsafe), '.git', 'config'),
    '[filter "made-up"]\n\tsmudge = cat\n'
  );
  const bytes = Buffer.from('from the chat\n');
  const { url } = await attachments.put(rooms.A, ATTACHMENT, 'md', bytes);
  rows.create(
    {
      roomId: rooms.A,
      id: ATTACHMENT,
      authorId: owner,
      name: 'notes.md',
      extension: 'md',
      mimeType: 'text/markdown',
      size: bytes.length,
      preview: null,
      url,
    },
    new Date().toISOString()
  );
  const entry = service.postAgentGreeting(rooms.A, {
    authorId: service.authorRegistry.agentRowsAt(ANA_PATH)[0]!.id,
    text: 'look',
    greeting: 'first-run',
  });
  db.transaction((tx) => rows.bind(rooms.A, [ATTACHMENT], entry.id, tx));
}, 60_000);
afterAll(() => resetAuditTrail());

const GONE = 'f'.repeat(40);

/** A request each write refuses, or answers without changing anything, so every door meets one state. */
const STEADY: Record<Write, object> = {
  save: { path: '../out.md', baseCommit: null, text: 'x' },
  move: { from: 'nothing-here.md', to: 'b.md', baseCommit: GONE },
  delete: { path: 'nothing-here.md', baseCommit: GONE },
  keep: { attachmentId: '01NOSUCHATTACHMENT', dir: '', baseCommit: null },
  repair: { action: 'commit' },
};

describe('the five writes answer as their hand routes did', () => {
  it.each(
    ROWS.flatMap((row) =>
      EVERY_WRITE.flatMap((write) =>
        (['A', 'B', 'plain', 'unsafe', 'no such room'] as const).map(
          (room) => [row, write, room] as const
        )
      )
    )
  )('%s: %s in room %s', async (row, write, room) => {
    const roomId = room === 'no such room' ? 'no-such-room' : rooms[room];
    const doors = await threeDoors(row, write, roomId, STEADY[write]);
    expect(doors.rest).toEqual(doors.hand);
    expect(doors.invoke).toEqual(doors.hand);
    if (row === 'agent seat' && room !== 'no such room') {
      // Room first: Ana is not on room B's roster, and is told it is a person's only in hers.
      expect([doors.hand.status, doors.hand.body.code]).toEqual(
        room === 'B'
          ? [404, 'room_not_found']
          : [403, write === 'repair' ? 'operator_only' : 'person_only']
      );
    }
    if (row === 'unverified' || row === 'revoked agent') expect(doors.hand.status).toBe(401);
  });

  it.each(ROWS.flatMap((row) => EVERY_WRITE.map((write) => [row, write] as const)))(
    'asks who is calling before it reads a malformed body: %s, %s',
    async (row, write) => {
      const doors = await threeDoors(row, write, rooms.B, { path: '', action: 'neither' });
      expect(doors.rest).toEqual(doors.hand);
      expect(doors.invoke.status).toBe(doors.hand.status);
      expect(doors.invoke.body.code).toBe(doors.hand.body.code);
      if (row === 'unverified') expect(doors.hand.status).toBe(401);
      if (row === 'owner') expect(doors.hand.body.code).toBe('invalid_request');
    }
  );

  it.each(EVERY_WRITE)('refuses a network sign-in on both doors: %s', async (write) => {
    for (const door of ['rest', 'invoke'] as const) {
      const res = await through(door, 'network', write, rooms.A, STEADY[write]);
      expect([res.status, res.body.code]).toEqual([403, 'not_from_network']);
    }
  });

  it('says what changed, the same way on every door, when a file moved on', async () => {
    const opened = await head(rooms.A);
    const saved = await through('rest', 'owner', 'save', rooms.A, {
      path: 'plan.md',
      baseCommit: null,
      text: 'theirs\n',
    });
    expect(saved.status).toBe(200);
    for (const [write, input] of [
      ['save', { path: 'plan.md', baseCommit: opened, text: 'mine\n' }],
      ['move', { from: 'plan.md', to: 'old.md', baseCommit: opened }],
      ['delete', { path: 'plan.md', baseCommit: opened }],
    ] as const) {
      const doors = await threeDoors('owner', write, rooms.A, input);
      expect(doors.hand.status, write).toBe(409);
      expect(doors.hand.body).toMatchObject({
        code: 'file_changed',
        conflict: { path: 'plan.md', commit: saved.body.commit },
      });
      expect(doors.rest).toEqual(doors.hand);
      expect(doors.invoke).toEqual(doors.hand);
    }
  });
});

it('makes each change as the signed-in person, one commit each, on every door', async () => {
  const lastCommit = () => git(rooms.B, ['log', '-1', '--format=%an|%ae|%s']);
  const did: Partial<Record<Door, string[]>> = {};
  for (const door of DOORS) {
    const seen: string[] = [];
    const run = async (write: Write, input: object) => {
      const res = await through(door, 'owner', write, rooms.B, input);
      expect(res.status, `${door} ${write}`).toBe(200);
      seen.push(`${Object.keys(res.body).sort().join()} ${await lastCommit()}`);
    };
    const at = async () => ({ baseCommit: await head(rooms.B) });
    const stray = path.join(store.repoPath(rooms.B), 'stray.md');
    await run('save', { path: 'draft.md', baseCommit: null, text: 'one\n' });
    await run('move', { from: 'draft.md', to: 'docs/final.md', ...(await at()) });
    await run('delete', { path: 'docs', ...(await at()) });
    await appendFile(stray, 'by hand\n');
    await run('repair', { action: 'commit' });
    await appendFile(stray, 'again\n');
    await run('repair', { action: 'discard', paths: ['stray.md'] });
    await run('delete', { path: 'stray.md', ...(await at()) });
    did[door] = seen;
  }
  expect(did.rest).toEqual(did.hand);
  expect(did.invoke).toEqual(did.hand);
  expect(did.rest![0]).toMatch(/person-[^|]+@dorkos\.local/);
});

it('keeps a posted attachment, on every door', async () => {
  for (const door of DOORS) {
    const res = await through(door, 'owner', 'keep', rooms.A, {
      attachmentId: ATTACHMENT,
      dir: door,
      baseCommit: null,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      paths: [`${door}/notes.md`],
      lastCommit: { subject: `Add ${door}/notes.md from the chat` },
    });
  }
});

it('says a name is taken, and that the room is busy, the same way on every door', async () => {
  const again = { attachmentId: ATTACHMENT, dir: 'taken', baseCommit: null };
  expect((await through('rest', 'owner', 'keep', rooms.A, again)).status).toBe(200);
  const taken = await threeDoors('owner', 'keep', rooms.A, again);
  expect([taken.hand.status, taken.hand.body.code]).toEqual([409, 'room_file_exists']);
  expect(taken.rest).toEqual(taken.hand);
  expect(taken.invoke).toEqual(taken.hand);

  const busy = () => Promise.reject(new RoomError('MERGE_IN_FLIGHT', 'Another change is landing.'));
  vi.spyOn(getRoomFileEditor(), 'save').mockImplementation(busy);
  vi.spyOn(getRoomFileEditor(), 'move').mockImplementation(busy);
  vi.spyOn(getRoomFileEditor(), 'remove').mockImplementation(busy);
  vi.spyOn(getRoomFileEditor(), 'saveAttachment').mockImplementation(busy);
  vi.spyOn(getRoomRepoService(), 'repairMainCheckout').mockImplementation(busy);
  for (const write of EVERY_WRITE) {
    const doors = await threeDoors(
      'owner',
      write,
      rooms.A,
      write === 'keep' ? again : STEADY[write]
    );
    expect([doors.hand.status, doors.hand.body.code], write).toEqual([429, 'merge_in_flight']);
    expect(doors.rest).toEqual(doors.hand);
    expect(doors.invoke).toEqual(doors.hand);
  }
});

describe('what a write leaves behind', () => {
  it('records the actor and the room, refused too, and never the file', async () => {
    await through('rest', 'agent seat', 'save', rooms.B, {
      path: 'secret-name.md',
      baseCommit: null,
      text: 'secret words\n',
    });
    const [refused] = audit.query(
      { action: 'rooms.file_saved', limit: 1 },
      { kind: 'owner' }
    ).events;
    expect(refused).toMatchObject({
      outcome: 'refused',
      error: 'ROOM_NOT_FOUND',
      actor: { kind: 'agent' },
      target: { type: 'room', id: rooms.B },
    });
    for (const [write, action] of [
      ['move', 'rooms.file_moved'],
      ['delete', 'rooms.file_deleted'],
      ['keep', 'rooms.file_kept_from_chat'],
      ['repair', 'rooms.files_repaired'],
    ] as const) {
      const count = () => audit.query({ action, limit: 200 }, { kind: 'owner' }).events.length;
      const before = count();
      await through('rest', 'owner', write, rooms.A, STEADY[write]);
      await through('invoke', 'agent seat', write, rooms.A, STEADY[write]);
      expect(count() - before, action).toBe(2);
    }
    expect(JSON.stringify(audit.query({ limit: 200 }, { kind: 'owner' }).events)).not.toContain(
      'secret'
    );
  });

  it.each(EVERY_WRITE)('says nothing of an error’s own words: %s', async (write) => {
    const MARKER = 'marker-only-the-error-holds';
    const fail = () => Promise.reject(new Error(`${MARKER} /made-up/path`));
    vi.spyOn(getRoomFileEditor(), 'save').mockImplementation(fail);
    vi.spyOn(getRoomFileEditor(), 'move').mockImplementation(fail);
    vi.spyOn(getRoomFileEditor(), 'remove').mockImplementation(fail);
    vi.spyOn(getRoomFileEditor(), 'saveAttachment').mockImplementation(fail);
    vi.spyOn(getRoomRepoService(), 'repairMainCheckout').mockImplementation(fail);
    const said = (['debug', 'info', 'warn', 'error'] as const).flatMap((level) => [
      vi.spyOn(logger, level).mockImplementation(() => undefined as never),
      registryLog[level],
    ]);
    const input =
      write === 'keep' ? { attachmentId: ATTACHMENT, dir: '', baseCommit: null } : STEADY[write];
    const hand = await through('hand', 'owner', write, rooms.A, input);
    expect(hand.status).toBe(500);
    for (const spy of said) spy.mockClear();
    for (const door of ['rest', 'invoke'] as const) {
      expect(await through(door, 'owner', write, rooms.A, input)).toEqual(hand);
    }
    const calls = said.flatMap((spy) => spy.mock.calls as unknown[][]);
    expect(calls.length).toBeGreaterThan(0);
    const words = calls.flat().map((part) => {
      const err = (part as { err?: unknown } | null)?.err;
      return `${JSON.stringify(part)} ${err instanceof Error ? `${err.message} ${err.stack}` : ''}`;
    });
    expect(words.join('\n')).not.toContain(MARKER);
    const trail = audit.query({ limit: 200 }, { kind: 'owner' }).events;
    expect(JSON.stringify(trail)).not.toContain(MARKER);
  });
});

describe('on an agent computer', () => {
  const mutable = env as { DORKOS_SERVER_ROLE?: string };
  const before = mutable.DORKOS_SERVER_ROLE;
  afterEach(() => {
    mutable.DORKOS_SERVER_ROLE = before;
  });

  /** What each write runs, once it is let through. */
  const runs = {
    save: () => vi.spyOn(getRoomFileEditor(), 'save'),
    move: () => vi.spyOn(getRoomFileEditor(), 'move'),
    delete: () => vi.spyOn(getRoomFileEditor(), 'remove'),
    keep: () => vi.spyOn(getRoomFileEditor(), 'saveAttachment'),
    repair: () => vi.spyOn(getRoomRepoService(), 'repairMainCheckout'),
  } satisfies Record<Write, () => unknown>;

  it.each(EVERY_WRITE)(
    'refuses the write on its REST path and at the gate /invoke runs: %s',
    async (write) => {
      mutable.DORKOS_SERVER_ROLE = 'agent-computer';
      const [method, route, id] = WRITES[write];
      expect(agentComputerRouteRefusal(method, `/api/rooms/${rooms.A}/${route}`)).not.toBeNull();
      const run = runs[write]();
      const refusal: unknown = await registry
        .invoke(id, { roomId: rooms.A, ...STEADY[write] })
        .catch((err) => err);
      expect(refusal).toBeInstanceOf(CapabilityGateRefusal);
      expect((refusal as CapabilityGateRefusal).decision.payload).toMatchObject({
        approvable: false,
        message: 'This is an agent computer. Only its hub changes its room files.',
      });
      expect(run).not.toHaveBeenCalled();
    }
  );
});

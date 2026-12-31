/**
 * `rooms.read_canvas` follows the room-read rule (spec `fewer-asks` §8.2.1, `read-room-canvas.ts`):
 * a team-only room's canvas passes on nothing for the team's own words and a writing chat's
 * sources for the rest; a room with a guest passes on its stranger source; a page, an app's screen
 * or a file in temp carries its own source anywhere; anything it cannot judge is unknown. Through
 * the real `rooms` capability over the real rooms service and canvas, wired as the boot wires them.
 *
 * @vitest-environment node
 */
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { CanvasDocument } from '@dorkos/shared/room-schemas';
import type { StreamEvent } from '@dorkos/shared/types';
import { eventFanOut } from '../../../core/event-fan-out.js';
import { composeRegistry, type CapabilityRegistry } from '../../../core/capabilities/index.js';
import {
  markRunningTurnOutsider,
  marksOf,
  recordTurnLevels,
} from '../../../core/turn-power/turn-levels.js';
import { resetChosenTurns } from '../../../core/turn-power/full-autonomy.js';
import {
  readSourcesOf,
  resetLiveOutsiderTurns,
} from '../../../core/turn-power/live-outsider-turns.js';
import { resetCarriedSources } from '../../../core/turn-power/carried-sources.js';
import {
  noteBridgedSender,
  setContinuationHoldDb,
} from '../../../core/turn-power/continuation-hold.js';
import {
  chatHoldsOutsideText,
  chatReadSources,
  sendingChatHolds,
} from '../../../core/turn-power/chat-outside-words.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { outsideFileTests } from '../../../runtimes/shared/tools/outside-file-places.js';
import { outsideTextSourceOf } from '../../../runtimes/shared/tools/outside-text-source.js';
import {
  CanvasDocumentStore,
  CanvasService,
  noteCanvasWrite,
  resetCanvasWriteMarks,
  roomScope,
  setCanvasFilePlace,
  setCanvasService,
  setCanvasWriterHolds,
  setCanvasWriterRecord,
  setCanvasWriterSources,
} from '../../../canvas/index.js';
import { roomsDomain } from '../../room-capabilities.js';
import type { RoomService } from '../../room-service.js';
import {
  agentLookupFor,
  createRoomHarness,
  scriptedRunner,
} from '../../__tests__/room-test-harness.js';
import type { RoomHarness } from '../../__tests__/room-test-harness.js';
import { roomCanvasPassedOn } from '../read-room-canvas.js';
import { noteCanvasRevision } from '../../../canvas/canvas-read-marks.js';
import { recordToPassOn } from '../../../core/turn-power/chat-outside-words.js';
import {
  addEverOutside,
  everOutsideOf,
  setEverOutsideDb,
} from '../../../core/turn-power/mark-record/ever-outside.js';

/** The sources alone of what a canvas read passes on. */
const roomCanvasSources = (...args: Parameters<typeof roomCanvasPassedOn>) =>
  roomCanvasPassedOn(...args).sources.map(({ source }) => source);

const ANA = '/agents/ana';
const BO = '/agents/bo';
const TOOL = 'rooms.read_canvas';
const identity = (agentPath: string) => ({
  agentPath,
  displayName: agentPath.slice(8),
  createdAt: '2026-11-17T12:00:00.000Z',
});

let counter = 0;
const fresh = () => `room-canvas-sources-${(counter += 1)}`;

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

let harness: RoomHarness;
/** Set by the tests of the saved record, so the others compare a read's marks alone. */
let keepsRecords = false;
let registry: CapabilityRegistry;
let roomId: string;
let bo: string;
let ana: string;

beforeEach(() => {
  resetChosenTurns();
  resetLiveOutsiderTurns();
  resetCarriedSources();
  resetCanvasWriteMarks();
  // As the boot wires them (`startup/records/record-ports.ts`).
  setCanvasWriterHolds(
    (sessionId) => sendingChatHolds(sessionId, false) || chatHoldsOutsideText(sessionId)
  );
  setCanvasWriterSources(chatReadSources);
  setCanvasFilePlace((file) =>
    outsideFileTests().holds(file)
      ? outsideTextSourceOf('claude-code', 'Read', { file_path: file })
      : null
  );
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  harness = createRoomHarness({
    agents: agentLookupFor({
      [ANA]: { name: 'ana', displayName: 'Ana', responseMode: 'mention-only' },
      [BO]: { name: 'bo', displayName: 'Bo', responseMode: 'mention-only' },
    }),
    runner: scriptedRunner(() => null),
    isOwnerMadeAgent: (agentId) => agentId === ANA || agentId === BO,
  });
  // After the harness, which installs a canvas writer of its own.
  setCanvasService(
    new CanvasService({
      documents: new CanvasDocumentStore(createTestDb()),
      channels: { publish: () => {}, viewers: () => 0 },
    })
  );
  registry = composeRegistry([roomsDomain], {
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    roomDeps: { rooms: harness.service },
  });
  roomId = harness.service.createRoom(
    { kind: 'channel', title: 'Garden club', members: [], agentPaths: [ANA, BO] },
    harness.viewer
  ).id;
  bo = harness.authors.resolveAgent(BO, 'Bo').id;
  ana = harness.authors.resolveAgent(ANA, 'Ana').id;
});

afterEach(() => {
  setCanvasWriterHolds(undefined);
  setCanvasWriterSources(undefined);
  setCanvasWriterRecord(undefined);
  setEverOutsideDb(undefined);
  keepsRecords = false;
  setCanvasFilePlace(undefined);
  setContinuationHoldDb(undefined);
  resetChosenTurns();
  resetLiveOutsiderTurns();
  resetCarriedSources();
  resetCanvasWriteMarks();
  vi.restoreAllMocks();
});

/** Bo puts a markdown document up, its write recorded from a chat that read `sources` first. */
async function boWrites(...sources: Parameters<typeof markRunningTurnOutsider>[2][]) {
  return boWritesFrom(fresh(), sources);
}

/** As {@link boWrites}, from a chat the caller may have set up first. */
async function boWritesFrom(
  chat: string,
  sources: Parameters<typeof markRunningTurnOutsider>[2][]
) {
  await ranAtFull(chat);
  for (const source of sources) markRunningTurnOutsider(chat, BO, source);
  const document = harness.service.canvas.open(roomId, bo, {
    type: 'markdown',
    content: 'Plant the beans.',
    title: 'plan',
  });
  noteCanvasWrite({
    scope: roomScope(roomId),
    documentId: document.id,
    rev: document.rev,
    writer: bo,
    sessionId: chat,
    action: 'open_canvas',
  });
  return document;
}

/** Ana reads the canvas (one document, or the list) from a fresh chat. */
async function anaReads(documentId?: string) {
  const chat = fresh();
  await ranAtFull(chat);
  await registry.invoke(
    TOOL,
    { roomId, ...(documentId ? { documentId } : {}) },
    {
      identity: identity(ANA),
      sessionId: chat,
      cwd: ANA,
      mcpServer: 'in-session',
      retryChannel: 'mcp-argument',
    }
  );
  return {
    marked: marksOf(chat, ANA).outsider === true,
    sources: readSourcesOf(chat),
    ...(keepsRecords ? { saved: everOutsideOf(chat) } : {}),
  };
}

describe('rooms.read_canvas follows the room-read rule', () => {
  it('a team-only room: the team’s own document and the list mark nothing', async () => {
    const document = await boWrites();
    expect(await anaReads(document.id)).toEqual({ marked: false, sources: [] });
    expect(await anaReads()).toEqual({ marked: false, sources: [] });
    // A person's write is never recorded: the owner's own words read clean by who wrote them.
    const owners = harness.service.canvas.open(roomId, harness.human, { type: 'json', data: {} });
    expect(await anaReads(owners.id)).toEqual({ marked: false, sources: [] });
  });

  it('a team-only room passes on what the writing chat read, and unknown when unrecorded', async () => {
    const document = await boWrites({ kind: 'web', tool: 'WebFetch', host: 'example.com' });
    const read = await anaReads(document.id);
    expect(read.marked).toBe(true);
    expect(read.sources).toContainEqual(
      expect.objectContaining({ kind: 'web', host: 'example.com' })
    );
    const unrecorded = harness.service.canvas.open(roomId, bo, {
      type: 'json',
      data: { beans: 3 },
    });
    expect((await anaReads(unrecorded.id)).sources).toEqual([
      expect.objectContaining({ kind: 'unknown' }),
    ]);
  });

  it('a writer chat holding a stranger’s words no read names passes on unknown beside C', async () => {
    const chat = fresh();
    await ranAtFull(chat);
    // A stranger spoke on its bridge with stranger marking off: nothing names their words.
    setContinuationHoldDb(createTestDb());
    noteBridgedSender(chat, { bridged: true, marked: false }, false);
    const linear = { kind: 'connector', connectionId: 'conn-c', toolkit: 'linear' } as const;
    const document = await boWritesFrom(chat, [linear]);
    const { sources } = await anaReads(document.id);
    expect(sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'connector', connectionId: 'conn-c' }),
        expect.objectContaining({ kind: 'unknown' }),
      ])
    );
  });

  it('a room with a guest passes on its stranger source', async () => {
    const river = harness.authors.resolveExternal({
      platformType: 'telegram',
      instanceId: 'bot-example',
      platformUserId: 'platform-person-7',
      displayName: 'River',
    });
    harness.service.addMember(roomId, harness.viewer, { authorId: river.id });
    const document = await boWrites();
    const read = await anaReads(document.id);
    expect(read.marked).toBe(true);
    expect(read.sources).toEqual([expect.objectContaining({ kind: 'room' })]);
  });

  it('the reader’s own doc reads clean in a guest room only while every version is its own', async () => {
    const river = harness.authors.resolveExternal({
      platformType: 'telegram',
      instanceId: 'bot-example',
      platformUserId: 'platform-person-9',
      displayName: 'River',
    });
    harness.service.addMember(roomId, harness.viewer, { authorId: river.id });
    /** Ana writes the doc from a clean chat, as the agent write path records it. */
    const anaWrites = async (documentId?: string) => {
      const chat = fresh();
      await ranAtFull(chat);
      const content = { type: 'markdown', content: 'Plant the beans.', title: 'plan' } as const;
      const written = documentId
        ? harness.service.canvas.update(roomId, ana, documentId, content)
        : harness.service.canvas.open(roomId, ana, content);
      const id = documentId ?? (written as { id: string }).id;
      const document = harness.service.canvas.get(roomId, id)!;
      noteCanvasWrite({
        scope: roomScope(roomId),
        documentId: id,
        rev: document.rev,
        writer: ana,
        sessionId: chat,
        action: documentId ? 'update_canvas' : 'open_canvas',
      });
      return document;
    };
    const reads = (document: CanvasDocument) =>
      roomCanvasSources(
        harness.service,
        roomId,
        [harness.service.canvas.get(roomId, document.id)!],
        ana
      );

    const own = await anaWrites();
    expect(reads(own)).toEqual([]);
    // A guest, then Bo, edit it; Ana writes it clean again afterwards. It never reads clean again.
    for (const editor of [river.id, bo]) {
      const document = await anaWrites();
      harness.service.canvas.update(roomId, editor, document.id, {
        type: 'markdown',
        content: 'Plant the beans, then the peas.',
      });
      await anaWrites(document.id);
      expect(reads(document), editor).toEqual([expect.objectContaining({ kind: 'room' })]);
    }
  });

  it('a doc whose history is missing or cut short is never clean in a guest room', async () => {
    const river = harness.authors.resolveExternal({
      platformType: 'telegram',
      instanceId: 'bot-example',
      platformUserId: 'platform-person-10',
      displayName: 'River',
    });
    harness.service.addMember(roomId, harness.viewer, { authorId: river.id });
    const chat = fresh();
    await ranAtFull(chat);
    const content = { type: 'markdown', content: 'Plant the beans.' } as const;
    const record = (document: CanvasDocument) =>
      noteCanvasWrite({
        scope: document.scope,
        documentId: document.id,
        rev: document.rev,
        writer: ana,
        sessionId: chat,
        action: 'open_canvas',
      });
    const readsOf = (document: CanvasDocument) =>
      roomCanvasSources(harness.service, roomId, [document], ana);
    // No write recorded for its version (one written before the record existed).
    expect(readsOf(harness.service.canvas.open(roomId, ana, content))).toEqual([
      expect.objectContaining({ kind: 'room' }),
    ]);
    // Its history forgotten, as a restart forgets it.
    const forgotten = harness.service.canvas.open(roomId, ana, { ...content, title: 'b' });
    record(forgotten);
    resetCanvasWriteMarks();
    expect(readsOf(forgotten)).toEqual([expect.objectContaining({ kind: 'room' })]);
    // A write recorded with no opening seen here (history cut short).
    const unseen = { ...forgotten, id: 'doc-never-opened-here' };
    record(unseen);
    expect(readsOf(unseen)).toEqual([expect.objectContaining({ kind: 'room' })]);
  });

  it('a page carries web, even in a team-only room', async () => {
    const page = harness.service.canvas.open(roomId, bo, {
      type: 'url',
      url: 'https://seeds.example.com/beans',
    });
    const read = await anaReads(page.id);
    expect(read.marked).toBe(true);
    expect(read.sources).toEqual([
      expect.objectContaining({ kind: 'web', host: 'seeds.example.com' }),
    ]);
  });
});

describe('roomCanvasSources: documents from outside, and what it cannot judge', () => {
  /** A document of this content, as the read is handed it. */
  const doc = (content: Record<string, unknown>): CanvasDocument =>
    ({
      id: `doc-${(counter += 1)}`,
      scope: roomScope(roomId),
      rev: 1,
      content,
      lastTouchedBy: bo,
    }) as unknown as CanvasDocument;
  const sourcesOf = (rooms: RoomService, content: Record<string, unknown>) =>
    roomCanvasSources(rooms, roomId, [doc(content)], ana);

  it('an app’s screen carries its server, a file in temp its folder, an unknown kind unknown', () => {
    const rooms = harness.service;
    expect(sourcesOf(rooms, { type: 'mcp_app', serverName: 'garden', uri: 'ui://plan' })).toEqual([
      expect.objectContaining({ kind: 'mcp', server: 'garden' }),
    ]);
    const temp = path.join(os.tmpdir(), 'beans.md');
    expect(sourcesOf(rooms, { type: 'file', sourcePath: temp })).toEqual([
      expect.objectContaining({ kind: 'file-place', place: 'temp' }),
    ]);
    expect(sourcesOf(rooms, { type: 'hologram' })).toEqual([
      expect.objectContaining({ kind: 'unknown' }),
    ]);
  });

  it('judges a relative file in the tree the row resolved it against, unknown with none', () => {
    const scratch = path.join(os.tmpdir(), 'scratch');
    const inTree = (tree: string | null) =>
      new Proxy(harness.service, {
        get: (target, key, receiver) =>
          key === 'canvas' ? { resolvedTreeOf: () => tree } : Reflect.get(target, key, receiver),
      });
    for (const sourcePath of ['notes.md', '~notes.md']) {
      expect(sourcesOf(inTree(scratch), { type: 'file', sourcePath }), sourcePath).toEqual([
        expect.objectContaining({ kind: 'file-place', place: 'temp' }),
      ]);
    }
    expect(sourcesOf(inTree(null), { type: 'file', sourcePath: 'notes.md' })).toEqual([
      expect.objectContaining({ kind: 'unknown' }),
    ]);
  });

  it('never reads a file as the reader’s own words, which are on disk now', async () => {
    const river = harness.authors.resolveExternal({
      platformType: 'telegram',
      instanceId: 'bot-example',
      platformUserId: 'platform-person-8',
      displayName: 'River',
    });
    harness.service.addMember(roomId, harness.viewer, { authorId: river.id });
    const chat = fresh();
    await ranAtFull(chat);
    const file = {
      ...doc({ type: 'file', sourcePath: '/agents/ana/README.md' }),
      lastTouchedBy: ana,
    };
    const markdown = {
      ...doc({ type: 'markdown', content: 'Plant the beans.' }),
      lastTouchedBy: ana,
    };
    for (const one of [file, markdown]) {
      // As the canvas service publishes an opening, then the agent write path records it.
      noteCanvasRevision(one.scope, one, 'opened');
      noteCanvasWrite({
        scope: one.scope,
        documentId: one.id,
        rev: one.rev,
        writer: ana,
        sessionId: chat,
        action: 'open_canvas',
      });
    }
    expect(roomCanvasSources(harness.service, roomId, [file], ana)).toEqual([
      expect.objectContaining({ kind: 'room' }),
    ]);
    expect(roomCanvasSources(harness.service, roomId, [markdown], ana)).toEqual([]);
  });

  it('a room whose team cannot be read is unknown, never clean', () => {
    const broken = new Proxy(harness.service, {
      get: (target, key, receiver) =>
        key === 'teamForReads'
          ? () => {
              throw new Error('store gone');
            }
          : Reflect.get(target, key, receiver),
    });
    expect(sourcesOf(broken, { type: 'markdown', content: 'Plant the beans.' })).toEqual([
      expect.objectContaining({ kind: 'unknown' }),
    ]);
  });
});

describe('rooms.read_canvas and the writing chat’s saved record', () => {
  const page = { kind: 'web' as const, host: 'example.com' };
  beforeEach(() => {
    keepsRecords = true;
    setEverOutsideDb(harness.db);
    setCanvasWriterRecord(recordToPassOn);
  });

  it('adds it to the reader’s, and marks nothing for it', async () => {
    const chat = fresh();
    addEverOutside(chat, [page]);
    const document = await boWritesFrom(chat, []);
    expect(await anaReads(document.id)).toEqual({ marked: false, sources: [], saved: [page] });
    expect(await anaReads((await boWrites()).id)).toMatchObject({ marked: false, saved: [] });
  });

  it('speaks for an unknown source, which still marks the reader', async () => {
    setCanvasWriterSources(() => undefined);
    setCanvasWriterHolds(() => true);
    const document = await boWrites();
    const read = await anaReads(document.id);
    expect(read).toMatchObject({ marked: true, saved: [] });
    expect(read.sources).toEqual([expect.objectContaining({ kind: 'unknown' })]);
    // With no record kept beside the write, the unknown source is saved.
    setCanvasWriterRecord(undefined);
    expect((await anaReads((await boWrites()).id)).saved).toEqual([{ kind: 'unknown' }]);
  });
});

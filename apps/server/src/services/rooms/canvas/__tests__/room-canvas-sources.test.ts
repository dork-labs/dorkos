/**
 * `rooms.read_canvas` follows the room-read rule (spec `fewer-asks` §8.2.1, `room-canvas-sources.ts`):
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
import { setContinuationHoldDb } from '../../../core/turn-power/continuation-hold.js';
import {
  chatHoldsOutsideText,
  sendingChatHolds,
  sendingChatSources,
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
import { roomCanvasSources } from '../room-canvas-sources.js';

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
  setCanvasWriterSources(sendingChatSources);
  setContinuationHoldDb(createTestDb());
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
  const chat = fresh();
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
  return { marked: marksOf(chat, ANA).outsider === true, sources: readSourcesOf(chat) };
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
    roomCanvasSources(rooms, roomId, [doc(content)], ana, TOOL);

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

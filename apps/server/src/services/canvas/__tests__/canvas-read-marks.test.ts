/**
 * Reading a canvas document marks the reader's turn only when its words are not the reader's own,
 * written clean (fewer-asks §6, `canvas-read-marks.ts`): a page always marks as web, and so do
 * another member's words, a version nobody recorded, and one written from a marked chat.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { ApprovalService } from '../../core/approvals/index.js';
import { eventFanOut } from '../../core/event-fan-out.js';
import {
  composeRegistry,
  initCapabilityTierGate,
  resetCapabilityTierGate,
  resetPermissionGate,
  type CapabilityRegistry,
} from '../../core/capabilities/index.js';
import { initPermissionGate } from '../../core/capabilities/permission-enforcement.js';
import {
  markRunningTurnOutsider,
  marksOf,
  recordTurnLevels,
} from '../../core/turn-power/turn-levels.js';
import { marksHold } from '../../core/turn-power/turn-marks.js';
import { setContinuationHoldDb } from '../../core/turn-power/continuation-hold.js';
import { resetChosenTurns } from '../../core/turn-power/full-autonomy.js';
import {
  readSourcesOf,
  resetLiveOutsiderTurns,
} from '../../core/turn-power/live-outsider-turns.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../runtimes/claude-code/runtime-constants.js';
import { uiDomain } from '../../core/self-description/dorkos-registry.js';
import { docChannelDomain } from '../doc-channel/grant-capabilities.js';
import { canvasSeatDomain } from '../seat/session-document-capability.js';
import { roomsSeatDomain } from '../../rooms/seat/room-canvas-state-capability.js';
import { roomsDomain } from '../../rooms/room-capabilities.js';
import { setRoomService } from '../../rooms/index.js';
import {
  agentLookupFor,
  createRoomHarness,
  scriptedRunner,
  type RoomHarness,
} from '../../rooms/__tests__/room-test-harness.js';
import {
  CanvasDocumentStore,
  CanvasService,
  canvasReadMark,
  noteCanvasWrite,
  resetCanvasWriteMarks,
  roomScope,
  setCanvasService,
  setCanvasWriterHolds,
} from '../index.js';
import {
  chatHoldsOutsideText,
  sendingChatHolds,
} from '../../core/turn-power/chat-outside-words.js';

const ANA = '/agents/ana';
const BEN = '/agents/ben';
const identity = (agentPath: string) => ({
  agentPath,
  displayName: agentPath.slice(8),
  createdAt: '2026-11-17T12:00:00.000Z',
});

let counter = 0;
const fresh = (name: string) => `canvas-read-marks-${name}-${(counter += 1)}`;
const held = (chat: string, agentPath = ANA) => marksHold(marksOf(chat, agentPath));

/** Run one turn in a chat set to Full autonomy, so its level and hold are recorded. */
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

/** A chat that ran clean, or one that then read a page. */
async function chat(name: string, marked = false, agentPath = ANA) {
  const id = fresh(name);
  await ranAtFull(id);
  if (marked) markRunningTurnOutsider(id, agentPath, { kind: 'web', tool: 'WebFetch' });
  return id;
}

let harness: RoomHarness;
let registry: CapabilityRegistry;

beforeEach(() => {
  resetChosenTurns();
  resetLiveOutsiderTurns();
  resetCanvasWriteMarks();
  // As the boot wires it (`startup/records/record-ports.ts`).
  setCanvasWriterHolds(
    (sessionId) => sendingChatHolds(sessionId, false) || chatHoldsOutsideText(sessionId)
  );
  setContinuationHoldDb(createTestDb());
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  initCapabilityTierGate({ approvals: new ApprovalService(createTestDb()) });
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => undefined,
  });
  harness = createRoomHarness({
    agents: agentLookupFor({
      [ANA]: { name: 'ana', displayName: 'Ana', responseMode: 'always' },
      [BEN]: { name: 'ben', displayName: 'Ben', responseMode: 'always' },
    }),
    runner: scriptedRunner(() => null),
  });
  setRoomService(harness.service);
  // After the harness, which installs a canvas writer of its own.
  setCanvasService(
    new CanvasService({
      documents: new CanvasDocumentStore(createTestDb()),
      channels: { publish: () => {}, viewers: () => 0 },
    })
  );
  const seat = [canvasSeatDomain, roomsSeatDomain];
  registry = composeRegistry([roomsDomain, uiDomain, docChannelDomain, ...seat], {
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    roomDeps: { rooms: harness.service },
  });
});

afterEach(() => {
  resetCapabilityTierGate();
  resetPermissionGate();
  setContinuationHoldDb(undefined);
  resetChosenTurns();
  resetLiveOutsiderTurns();
  resetCanvasWriteMarks();
  setCanvasWriterHolds(undefined);
  vi.restoreAllMocks();
});

const asAgent = (sessionId: string, agentPath = ANA) => ({
  identity: identity(agentPath),
  sessionId,
  cwd: agentPath,
  mcpServer: 'in-session' as const,
  retryChannel: 'mcp-argument' as const,
  // The tools port's door (§5.11): the inner canvas read, through the same registry and gate,
  // its answer handed back as plain JSON as the port hands it.
  subCall: async (tool: string, input: unknown) => {
    const output = await registry.invoke(tool, input, {
      ...asAgent(sessionId, agentPath),
      subCallOf: 'call-under-test',
    });
    return { ok: true as const, output: JSON.parse(JSON.stringify(output)) };
  },
});

describe('ui.read_canvas_document', () => {
  /** Put a document on the chat's own canvas through the real write path, and read it back. */
  async function writeThenRead(content: Record<string, unknown>, writerMarked: boolean) {
    const session = await chat('session', writerMarked);
    const written = (await registry.invoke(
      'ui.control',
      { action: 'open_canvas', content },
      asAgent(session)
    )) as { documentId: string };
    // A later clean turn of the same chat reads it.
    resetLiveOutsiderTurns();
    await ranAtFull(session);
    const read = (await registry.invoke(
      'ui.read_canvas_document',
      { documentId: written.documentId },
      asAgent(session)
    )) as { content?: unknown };
    expect(read.content).toMatchObject({ type: content.type });
    return session;
  }

  it('leaves an unmarked turn unmarked when it reads its own words, written clean', async () => {
    const session = await writeThenRead({ type: 'markdown', content: 'Water the garden.' }, false);
    expect(held(session)).toBe(false);
  });

  it('marks a turn that reads words its chat wrote while it held outside words', async () => {
    const session = await writeThenRead({ type: 'markdown', content: 'Water the garden.' }, true);
    expect(held(session)).toBe(true);
  });

  it('marks a page as web, whoever opened it', async () => {
    const session = await writeThenRead({ type: 'url', url: 'https://example.com/garden' }, false);
    expect(held(session)).toBe(true);
    expect(readSourcesOf(session)).toMatchObject([{ kind: 'web' }]);
  });
});

describe('rooms.read_canvas', () => {
  let roomId: string;
  let ana: string;
  let ben: string;

  beforeEach(() => {
    roomId = harness.service.createRoom(
      { kind: 'channel', title: 'Garden', members: [], agentPaths: [ANA, BEN] },
      harness.viewer
    ).id;
    ana = harness.authors.resolveAgent(ANA, 'Ana').id;
    ben = harness.authors.resolveAgent(BEN, 'Ben').id;
  });

  /** A markdown document by `author`, its write recorded from `writerChat` unless it is null. */
  function put(author: string, writerChat: string | null) {
    const document = harness.service.canvas.open(roomId, author, {
      type: 'markdown',
      content: 'Plant the beans.',
      title: 'plan',
    });
    if (writerChat) {
      noteCanvasWrite({
        scope: roomScope(roomId),
        documentId: document.id,
        rev: document.rev,
        writer: author,
        sessionId: writerChat,
        action: 'open_canvas',
      });
    }
    return document;
  }

  async function readAs(reader: string, documentId?: string) {
    const read = (await registry.invoke(
      'rooms.read_canvas',
      { roomId, ...(documentId ? { documentId } : {}) },
      asAgent(reader)
    )) as { content?: unknown; documents?: unknown[] };
    expect(documentId ? read.content : read.documents).toBeTruthy();
    return held(reader);
  }

  it('leaves an unmarked turn unmarked when it reads its own document and the list', async () => {
    const document = put(ana, await chat('writer'));
    expect(await readAs(await chat('reader'), document.id)).toBe(false);
    expect(await readAs(await chat('reader'))).toBe(false);
  });

  it('marks a turn that reads another agent’s document, and a list holding one', async () => {
    const document = put(ben, await chat('ben-writer', false, BEN));
    expect(await readAs(await chat('reader'), document.id)).toBe(true);
    expect(await readAs(await chat('reader'))).toBe(true);
  });

  it('marks its own document written from a marked chat, or with no recorded write', async () => {
    const dirty = put(ana, await chat('writer', true));
    expect(await readAs(await chat('reader'), dirty.id)).toBe(true);
    const unknown = put(ana, null);
    expect(await readAs(await chat('reader'), unknown.id)).toBe(true);
  });

  it('marks a person’s document: no person’s write is recorded yet', async () => {
    const document = put(harness.human, null);
    expect(await readAs(await chat('reader'), document.id)).toBe(true);
  });

  /** Ana puts a markdown document on the room's table through the real write path. */
  async function writeThroughControl(writerChat: string) {
    const written = (await registry.invoke(
      'ui.control',
      {
        action: 'open_canvas',
        content: { type: 'markdown', content: 'Plant the beans.', title: 'plan' },
        target: { roomId },
      },
      asAgent(writerChat)
    )) as { documentId: string };
    return written.documentId;
  }

  it('reads clean after the agent wrote it through the real write path from a clean chat', async () => {
    const documentId = await writeThroughControl(await chat('writer'));
    expect(await readAs(await chat('reader'), documentId)).toBe(false);
  });

  it('marks once a person edits the agent’s clean document', async () => {
    const documentId = await writeThroughControl(await chat('writer'));
    harness.service.canvas.update(roomId, harness.human, documentId, {
      type: 'markdown',
      content: 'Plant the beans, then the peas.',
    });
    expect(await readAs(await chat('reader'), documentId)).toBe(true);
  });

  it('marks the agent’s document written through the real path from a marked chat', async () => {
    const documentId = await writeThroughControl(await chat('writer', true));
    expect(await readAs(await chat('reader'), documentId)).toBe(true);
  });

  it('forgets a clean write once the document leaves the table, so its id and version reused mark', async () => {
    const documentId = await writeThroughControl(await chat('writer'));
    const document = harness.service.canvas.get(roomId, documentId)!;
    const same = { ...document };
    expect(canvasReadMark(same, ana, 'rooms.read_canvas')).toBeNull();
    // A person closes it; the same id and version come back on the table.
    harness.service.canvas.close(roomId, harness.human, documentId);
    expect(canvasReadMark(same, ana, 'rooms.read_canvas')).not.toBeNull();
  });

  it('marks its own document when the boot handed in no writer check', async () => {
    setCanvasWriterHolds(undefined);
    const document = put(ana, await chat('writer'));
    expect(await readAs(await chat('reader'), document.id)).toBe(true);
  });
});

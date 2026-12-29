/**
 * A post, a reply, a new room and a document on a canvas, on the app's own paths, from an agent whose running turn is
 * marked, ask a person first when anyone outside the team would read them, and write nothing
 * until then. A team-only room, an unmarked turn and a person's own words are not held. Each is
 * asked at both doors, the REST path and `/invoke`, over the real gates and a real database.
 *
 * @vitest-environment node
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import type { UiCanvasContent } from '@dorkos/shared/schemas';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  ApprovalService,
  initApprovalSubjectResolvers,
} from '../../services/core/approvals/index.js';
import { canvasTitle } from '../../services/canvas/index.js';
import { readOwnerAccount } from '../../services/core/auth/index.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../services/core/capabilities/permission-enforcement.js';
import {
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../services/core/capabilities/tier-enforcement.js';
import { recordTurnLevels } from '../../services/core/turn-power/turn-levels.js';
import { getRoomService } from '../../services/rooms/index.js';
import { roomCanvasWriteDoors } from '../../services/rooms/doors/room-canvas-write-doors.js';
import { roomMembershipCapabilities } from '../../services/rooms/manage/room-membership-capabilities.js';
import { roomTalkCapabilities } from '../../services/rooms/manage/room-talk-capabilities.js';
import { viewerOf } from '../../services/rooms/__tests__/room-viewers.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../services/runtimes/claude-code/runtime-constants.js';
import { registerRoomWriteHolds } from '../../startup/steps/capability-wiring/room-write-holds.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { ANA_PATH, roomAuthorInstall } from './room-author-harness.js';
import { doorsOf, type Answer, type Row, type Write } from './room-writes-hand-routes.js';

const CAPABILITIES = [
  ...roomMembershipCapabilities,
  ...roomTalkCapabilities,
  ...roomCanvasWriteDoors,
];
const ownerMade = (agentId: string) => agentId === 'ULID_ANA';
const install = roomAuthorInstall(
  () => {
    const registry = composeRegistry([{ name: 'rooms', capabilities: CAPABILITIES }], {
      logger: noopLogger,
      roomDeps: { rooms: getRoomService() } as never,
    });
    return [
      {
        path: '/',
        routes: createCapabilityHttpRoutes({
          registry: () => registry,
          capabilities: CAPABILITIES,
        }),
      },
      { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
    ];
  },
  { isOwnerMadeAgent: ownerMade }
);
const { rest, invoke } = doorsOf(install);

/** The owner and Ana; and the owner, Ana and a guest. */
let teamRoom = '';
let guestRoom = '';
let owner = '';
let guest = '';
let ana = '';
/** The first message in each room, and the document on its canvas. */
const root: Record<string, string> = {};
const documents: Record<string, string> = {};
/** Where the cards go. */
let approvals: ApprovalService;
/** Ends the turns a test left running. */
let endTurns: Array<() => Promise<unknown>> = [];

/** Start a turn for Ana that stays running until the test ends, marked or not. */
async function startTurn(marked: boolean): Promise<void> {
  let finish = () => {};
  const finished = new Promise<void>((resolve) => (finish = resolve));
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'text_delta', data: { text: 'Working.' } } as StreamEvent;
        await finished;
      },
    } as unknown as AgentRuntime,
    () => 'default'
  );
  const turn = runtime.sendMessage('ana-chat', 'turn', {
    cwd: ANA_PATH,
    ...(marked ? { carriedMarks: { outsider: true } } : {}),
  });
  await turn.next();
  endTurns.push(async () => {
    finish();
    await turn.return(undefined);
  });
}

beforeAll(() => {
  const service = getRoomService();
  owner = service.authorRegistry.bindOwner(readOwnerAccount()!.id).id;
  ana = service.authorRegistry.resolveAgent(ANA_PATH, 'Ana').id;
  guest = install.externalAuthorId();
  const viewer = viewerOf(service, owner);
  const open = (title: string, members: string[]) => {
    const { id } = service.createRoom(
      { kind: 'channel', title, members, agentPaths: [ANA_PATH] },
      viewer
    );
    service.updateMembership(id, viewer, ana, 'silent');
    root[id] = service.post(id, viewer, { authorId: owner, text: 'The first message' }).id;
    documents[id] = service.canvas.open(id, owner, { type: 'markdown', content: 'Notes' }).id;
    return id;
  };
  teamRoom = open('Release train', []);
  guestRoom = open('Launch with Sam', [guest]);
});

beforeEach(() => {
  everyKeyReachesAll();
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => undefined,
  });
  approvals = new ApprovalService(createTestDb());
  initCapabilityTierGate({ approvals });
  registerRoomWriteHolds({ isOwnerMadeAgent: ownerMade });
});
afterEach(async () => {
  await Promise.all(endTurns.map((end) => end()));
  endTurns = [];
  resetCapabilityTierGate();
  initApprovalSubjectResolvers({});
  resetPermissionGate();
  installProgramReach(null);
});
afterAll(() => registerRoomWriteHolds());

const post = (roomId: string, extra: object = {}): Write => ({
  id: 'rooms.post_message',
  method: 'post',
  path: `/${roomId}/entries`,
  params: { roomId },
  body: { text: 'The plan is ready.', ...extra },
});
const reply = (roomId: string, extra: object = {}): Write => ({
  id: 'rooms.reply_in_thread',
  method: 'post',
  path: `/${roomId}/threads`,
  params: { roomId },
  body: { rootEntryId: root[roomId], text: 'The plan is ready.', ...extra },
});
let opened = 0;
const open = (extra: object): Write => ({
  id: 'rooms.open',
  method: 'post',
  path: '',
  params: {},
  body: { kind: 'channel', title: `Plans ${(opened += 1)}`, ...extra },
});

const show = (roomId: string): Write => ({
  id: 'rooms.open_canvas_document',
  method: 'post',
  path: `/${roomId}/canvas`,
  params: { roomId },
  body: { content: { type: 'markdown', content: 'The plan is ready.' } },
});
const change = (
  roomId: string,
  body: object = { content: { type: 'markdown', content: 'The plan is ready.' } }
): Write => ({
  id: 'rooms.change_canvas_document',
  method: 'patch',
  path: `/${roomId}/canvas/${documents[roomId]}`,
  params: { roomId, documentId: documents[roomId] },
  body,
});

/** Every message and document in both rooms, and every room: what a held call must leave alone. */
const written = () => {
  const service = getRoomService();
  const viewer = viewerOf(service, owner);
  return JSON.stringify([
    service.listRooms(viewer).map((room) => room.id),
    ...[teamRoom, guestRoom].map((id) => service.listEntries(id, viewer, { limit: 200 })),
    ...[teamRoom, guestRoom].map((id) => service.canvas.list(id)),
  ]);
};

/** The answer is the approval, not a post that landed or a room that opened. */
function expectHeld(answer: Answer, id: string): void {
  expect(answer.status).toBe(202);
  expect(answer.body).toMatchObject({ status: 'approval_required', capabilityId: id });
  for (const key of ['accepted', 'entryId', 'seq', 'id'])
    expect(answer.body).not.toHaveProperty(key);
}
/** The write went through. */
function expectDone(answer: Answer, write: Write): void {
  expect(answer.status).toBeLessThan(300);
  const landed = write.id.endsWith('_canvas_document')
    ? { contentType: 'markdown' }
    : write.id === 'rooms.open'
      ? { kind: 'channel' }
      : { accepted: true };
  expect(answer.body).toMatchObject(landed);
}

const DOORS = [
  ['the path', rest],
  ['/invoke', invoke],
] as const;

describe.each(DOORS)('an agent’s marked turn, on %s', (_name, door) => {
  it.each([
    ['a post in a room with a guest', () => post(guestRoom)],
    ['a post that names another chat', () => post(guestRoom, { sessionId: 'some-other-chat' })],
    ['a reply in a room with a guest', () => reply(guestRoom)],
    ['a post in a room nobody has', () => post('no-such-room')],
    ['a document in a room with a guest', () => show(guestRoom)],
    ['new content in a room with a guest', () => change(guestRoom)],
    ['a new room with a guest', () => open({ members: [guest] })],
    ['a new room with an id nobody has', () => open({ members: ['nobody-here'] })],
    ['a new room with a folder nobody has', () => open({ agentPaths: ['/agents/nobody'] })],
  ])('%s asks first, and nothing is written', async (_what, write) => {
    await startTurn(true);
    const before = written();
    const call = write();
    expectHeld(await door('agent seat', call), call.id);
    expect(written()).toBe(before);
  });

  it.each([
    ['a post', () => post(guestRoom)],
    ['a reply', () => reply(guestRoom)],
  ])(
    'the card for %s names the room, and shows the words to the person alone',
    async (_what, write) => {
      initApprovalSubjectResolvers({ room: (id) => (id === guestRoom ? '#launch' : undefined) });
      await startTurn(true);
      await door('agent seat', write());
      const [card] = approvals.listPending(true);
      expect(card!.subject).toMatchObject({ kind: 'room', label: '#launch', id: guestRoom });
      expect(card!.summary).toContain('room: "#launch"');
      expect(card!.detail).toBe('The plan is ready.');
      expect(approvals.listPending()[0]).toMatchObject({ detailWithheld: true });
      // The sentence too: an agent, a chat's stream and the audit log all read it.
      for (const seen of [
        card!.summary,
        approvals.listPending(),
        approvals.getPending(card!.approvalId),
      ])
        expect(JSON.stringify(seen)).not.toContain('The plan');
    }
  );

  it.each([
    ['a post', (text: string) => post(guestRoom, { text })],
    ['a reply', (text: string) => reply(guestRoom, { text })],
  ])('the card for %s hides no words', async (_what, write) => {
    await startTurn(true);
    const long = `${'word '.repeat(2_000)}the last words`;
    await door('agent seat', write(long));
    expect(approvals.listPending(true)[0]!.detail).toBe(long);
  });

  it('the card for a message too long to show whole says so first', async () => {
    await startTurn(true);
    await door('agent seat', post(guestRoom, { text: 'word '.repeat(4_000) }));
    expect(approvals.listPending(true)[0]!.detail).toMatch(
      /^This message is too long to show whole\. These are its first 15,000 of 20,000 characters\.\n\nword word/
    );
  });

  /** Ask to put this on the canvas, or in place of what is there; the card, and what an agent reads of it. */
  const cardFor = async (what: 'open' | 'change', body: object) => {
    initApprovalSubjectResolvers({ room: (id) => (id === guestRoom ? '#launch' : undefined) });
    await startTurn(true);
    const write = what === 'open' ? { ...show(guestRoom), body } : change(guestRoom, body);
    expectHeld(await door('agent seat', write), write.id);
    const [card] = approvals.listPending(true);
    const others = [card!.summary, approvals.listPending(), approvals.getPending(card!.approvalId)];
    return { card: card!, others: JSON.stringify(others) };
  };
  const plan = { type: 'markdown', title: 'Launch plan', content: 'The plan\nis ready.' };

  it('the card for a new document names the room, and shows what goes up to the person alone', async () => {
    const { card, others } = await cardFor('open', { content: plan, pinned: true });
    expect(card.subject).toMatchObject({ kind: 'room', label: '#launch', id: guestRoom });
    expect(card.summary).toContain('room: "#launch"');
    expect(card.detail).toBe(
      'Pins it\nKind: text\nTitle: "Launch plan"\nText:\n\nThe plan\nis ready.'
    );
    expect(others).toContain('detailWithheld');
    expect(others).not.toMatch(/Launch plan|is ready/);
  });

  it('the card for a change names the document it would replace', async () => {
    const { card, others } = await cardFor('change', { content: plan });
    expect(card.summary).toContain('room: "#launch"');
    expect(card.detail).toBe(
      'Replaces: "Document" (text)\nKind: text\nTitle: "Launch plan"\nText:\n\nThe plan\nis ready.'
    );
    expect(others).not.toMatch(/Launch plan|is ready/);
  });

  it.each([
    [{ type: 'url', url: 'https://example.com/plan' }, 'Address: "https://example.com/plan"'],
    [{ type: 'file', sourcePath: 'docs/plan.md' }, 'File: "docs/plan.md"'],
    [{ type: 'image', src: 'art/plan.png' }, 'From: "art/plan.png"'],
    [{ type: 'json', data: { step: 1 } }, 'Data:\n\n{\n  "step": 1\n}'],
    [
      { type: 'image', src: `data:image/png;base64,${'A'.repeat(4_096)}` },
      'From: data inside the document (image/png, 3 KB)',
    ],
    // These can be read, so they show whole.
    [{ type: 'image', src: 'data:image/svg+xml;base64,PHN2Zz4=' }, 'From: "data:image/svg+xml;'],
    [{ type: 'csv', src: 'data:image/png;base64,YSxi' }, 'From: "data:image/png;base64,YSxi"'],
  ])(
    'the card for %o shows the name the canvas gives it, and what it holds',
    async (content, shown) => {
      const { card } = await cardFor('open', { content });
      expect(card.detail).toContain(
        `Title: "${canvasTitle(content as UiCanvasContent)}"\n${shown}`
      );
    }
  );

  it('the card for a document already on the canvas names what it would replace', async () => {
    const { canvas } = getRoomService();
    const there = {
      type: 'markdown',
      title: 'Notes',
      sourcePath: 'plan.md',
      content: 'Old',
    } as const;
    const { id } = canvas.open(guestRoom, owner, there);
    try {
      const { card } = await cardFor('open', {
        content: { type: 'markdown', sourcePath: 'plan.md', content: 'New' },
        pinned: true,
      });
      // No pin line: opening it again leaves the pin as it is.
      expect(card.detail).toBe(
        'Replaces: "Notes" (text)\nKind: text\nTitle: "plan.md"\nFile: "plan.md"\nText:\n\nNew'
      );
    } finally {
      canvas.close(guestRoom, owner, id);
    }
  });

  it('the card says so when it can’t check what an open would replace, and still asks', async () => {
    const lookup = vi.spyOn(getRoomService().canvas, 'get').mockImplementation(() => {
      throw new Error('no table');
    });
    try {
      const { card } = await cardFor('open', { content: plan, pinned: true });
      expect(card.detail).toMatch(
        /^May replace a document: DorkOS couldn’t check\nPins it\nKind: text\n/
      );
    } finally {
      lookup.mockRestore();
    }
  });

  it('the card counts the routes a new document asks for, and says they start off', async () => {
    const route = { id: 'log', on: 'vote', to: 'log', turn: { mode: 'none' } };
    const { card } = await cardFor('open', { content: plan, channel: { routes: [route] } });
    expect(card.detail).toMatch(/^Routes it asks for: 1 \(off until allowed\)\nKind: text\n/);
  });

  it('a title can’t pass for a line of the card’s own', async () => {
    const title = 'Plan\nReplaces: nothing';
    const { card } = await cardFor('change', { content: { ...plan, title } });
    expect(card.detail!.match(/^Replaces: .*$/gm)).toEqual(['Replaces: "Document" (text)']);
  });

  it('the card for a document too long to show whole says so first', async () => {
    const content = { type: 'markdown', content: 'word '.repeat(4_000) };
    const { card } = await cardFor('open', { content });
    expect(card.detail).toMatch(
      /^This document is too long to show whole\. These are its first 15,000 of 20,\d{3} characters\.\n\nKind: text\n/
    );
  });

  it.each([
    ['a post in a team-only room', () => post(teamRoom)],
    ['a reply in a team-only room', () => reply(teamRoom)],
    ['a document in a team-only room', () => show(teamRoom)],
    ['new content in a team-only room', () => change(teamRoom)],
    ['a pin, with no words, in a room with a guest', () => change(guestRoom, { pinned: true })],
    ['a new room with the team', () => open({ members: [owner], agentPaths: [ANA_PATH] })],
  ])('%s goes through', async (_what, write) => {
    await startTurn(true);
    const call = write();
    expectDone(await door('agent seat', call), call);
  });
});

const EVERYWHERE: ReadonlyArray<readonly [string, () => Write]> = [
  ['a post in a room with a guest', () => post(guestRoom)],
  ['a reply in a room with a guest', () => reply(guestRoom)],
  ['a document in a room with a guest', () => show(guestRoom)],
  ['new content in a room with a guest', () => change(guestRoom)],
  ['a new room with a guest', () => open({ members: [guest] })],
  ['a post in a team-only room', () => post(teamRoom)],
];

describe.each(DOORS)('nobody else is held, on %s', (_name, door) => {
  it.each(EVERYWHERE)('an agent’s unmarked turn: %s', async (_what, write) => {
    await startTurn(false);
    const call = write();
    expectDone(await door('agent seat', call), call);
  });

  // The two rows a room answers at all for a person; the rest are refused before any hold.
  const PEOPLE: readonly Row[] = ['owner', 'network'];
  it.each(PEOPLE.flatMap((row) => EVERYWHERE.map(([what, write]) => [row, what, write] as const)))(
    '%s, while an agent’s marked turn runs: %s',
    async (row, _what, write) => {
      await startTurn(true);
      const call = write();
      expectDone(await door(row, call), call);
    }
  );
});

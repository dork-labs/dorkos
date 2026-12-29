/**
 * A post, a reply and a new room on the app's own paths, from an agent whose running turn is
 * marked, ask a person first when anyone outside the team would read them, and write nothing
 * until then. A team-only room, an unmarked turn and a person's own words are not held. Each is
 * asked at both doors, the REST path and `/invoke`, over the real gates and a real database.
 *
 * @vitest-environment node
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  ApprovalService,
  initApprovalSubjectResolvers,
} from '../../services/core/approvals/index.js';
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

const CAPABILITIES = [...roomMembershipCapabilities, ...roomTalkCapabilities];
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
/** The first message in each room. */
const root: Record<string, string> = {};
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

/** Every message in both rooms, and every room: what a held call must leave alone. */
const written = () => {
  const service = getRoomService();
  const viewer = viewerOf(service, owner);
  return JSON.stringify([
    service.listRooms(viewer).map((room) => room.id),
    ...[teamRoom, guestRoom].map((id) => service.listEntries(id, viewer, { limit: 200 })),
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
  expect(answer.body).toMatchObject(
    write.id === 'rooms.open' ? { kind: 'channel' } : { accepted: true }
  );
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

  it.each([
    ['a post in a team-only room', () => post(teamRoom)],
    ['a reply in a team-only room', () => reply(teamRoom)],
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

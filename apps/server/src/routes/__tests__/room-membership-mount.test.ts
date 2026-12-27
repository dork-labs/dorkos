/**
 * Opening a room, changing it, its members and handles on the capability mount (DOR-4978) answer
 * every caller what their deleted hand routes did, on the REST path and on `/invoke`
 * (`room-writes-hand-routes.ts` holds those routes as they were).
 *
 * @vitest-environment node
 */
import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import { createTestDb } from '@dorkos/test-utils/db';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { readOwnerAccount } from '../../services/core/auth/index.js';
import { getRoomService } from '../../services/rooms/index.js';
import { roomMembershipCapabilities } from '../../services/rooms/manage/room-membership-capabilities.js';
import { viewerOf } from '../../services/rooms/__tests__/room-viewers.js';
import { AuditLog } from '../../services/record/audit/audit-log.js';
import { AccountIds } from '../../services/record/audit/account-ids.js';
import {
  initAuditTrail,
  recordAudit,
  resetAuditTrail,
} from '../../services/record/audit/audit-trail.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { ANA_PATH, roomAuthorInstall } from './room-author-harness.js';
import { deletedRoomWrites, doorsOf, ROWS, type Write } from './room-writes-hand-routes.js';

// This file tests each door's own answer to a key, so its key reaches all chats.
beforeEach(() => everyKeyReachesAll());
afterEach(() => installProgramReach(null));

const install = roomAuthorInstall(() => {
  const registry = composeRegistry([{ name: 'rooms', capabilities: roomMembershipCapabilities }], {
    logger: noopLogger,
    roomDeps: { rooms: getRoomService() } as never,
    roomControlAudit: recordAudit,
  });
  return [
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: roomMembershipCapabilities,
      }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
    { path: '/api/twin', routes: deletedRoomWrites() },
  ];
});
const doors = doorsOf(install);

/** Room A: the owner and Ana's seat. Room B: the owner only, so Ana is not a member. */
let roomA = '';
let roomB = '';
let ana = '';
let owner = '';
let audit: AuditLog;

beforeAll(() => {
  const db = createTestDb();
  audit = new AuditLog(db);
  initAuditTrail({
    log: audit,
    accounts: new AccountIds({ db, installId: 'test', readOwnerAccount: () => null }),
  });
  const service = getRoomService();
  owner = service.authorRegistry.bindOwner(readOwnerAccount()!.id).id;
  const open = (title: string, agentPaths: string[]) =>
    service.createRoom(
      { kind: 'channel', title, members: [], agentPaths },
      viewerOf(service, owner)
    ).id;
  roomA = open('Release train', [ANA_PATH]);
  roomB = open('Owner notes', []);
  ana = service.authorRegistry.resolveAgent(ANA_PATH, 'Ana').id;
});
afterAll(() => resetAuditTrail());

let made = 0;
/** Opening a channel no door has opened yet. */
const openChannel = (more: object = {}): Write => ({
  id: 'rooms.open',
  method: 'post',
  path: '',
  params: {},
  body: { kind: 'channel', title: `Harbor ${(made += 1)}`, ...more },
});
const change = (roomId: string, body: object = { topic: 'Launch week' }): Write => ({
  id: 'rooms.change_settings',
  method: 'patch',
  path: `/${roomId}`,
  params: { roomId },
  body,
});
const seat = (roomId: string, body: object = { authorId: 'nobody-here' }): Write => ({
  id: 'rooms.seat_member',
  method: 'post',
  path: `/${roomId}/members`,
  params: { roomId },
  body,
});
const respond = (roomId: string, body: object = { responseMode: 'silent' }): Write => ({
  id: 'rooms.set_member_response',
  method: 'patch',
  path: `/${roomId}/members/${ana}`,
  params: { roomId, authorId: ana },
  body,
});
const move = (roomId: string, body: object = {}): Write => ({
  id: 'rooms.move_seat',
  method: 'post',
  path: `/${roomId}/members/${ana}/reseat`,
  params: { roomId, authorId: ana },
  body,
});
const rename = (authorId: string, handle: unknown): Write => ({
  id: 'rooms.rename_author',
  method: 'patch',
  path: `/authors/${authorId}/handle`,
  params: { authorId },
  body: { handle },
});

/** The writes in a room, by capability. */
const IN_ROOM: ReadonlyArray<readonly [string, (roomId: string, body?: object) => Write]> = [
  ['rooms.change_settings', change],
  ['rooms.seat_member', seat],
  ['rooms.set_member_response', respond],
  ['rooms.move_seat', move],
];

describe.each(IN_ROOM)('%s answers as its hand route did', (id, write) => {
  it.each(ROWS)('%s, in a room they are in', async (row) => {
    const hand = await doors.hand(row, write(roomA));
    expect(await doors.rest(row, write(roomA))).toEqual(hand);
    // By id a success is always 200; the body is the same.
    const invoke = await doors.invoke(row, write(roomA));
    expect(invoke.body).toEqual(hand.body);
    expect(invoke.status).toBe(hand.status < 300 ? 200 : hand.status);
    if (row === 'network') expect(hand.body.code).not.toBe('not_from_network');
    if (row === 'agent seat') expect(hand.status).toBe(403);
    if (row === 'unverified' || row === 'revoked agent') expect(hand.status).toBe(401);
  });

  // Moving a seat asks for a person before it reads the room: its own rows are below.
  it('answers a non-member 404 before any 403', async () => {
    if (id === 'rooms.move_seat') return;
    const hand = await doors.hand('agent seat', write(roomB));
    expect([hand.status, hand.body.code]).toEqual([404, 'room_not_found']);
    expect(await doors.rest('agent seat', write(roomB))).toEqual(hand);
    expect(await doors.invoke('agent seat', write(roomB))).toEqual(hand);
  });

  it('answers a bad body 400 before it asks who is calling', async () => {
    const bad = { [id === 'rooms.move_seat' ? 'account' : 'responseMode']: 7, title: 7 };
    // An unverified token would be 401 if the caller were asked first.
    for (const door of [doors.hand, doors.rest, doors.invoke]) {
      const answer = await door('unverified', write(roomA, bad));
      expect([answer.status, answer.body.code]).toEqual([400, 'invalid_request']);
    }
  });
});

describe('rooms.move_seat', () => {
  it.each([
    ['its own room', () => roomA],
    ['a room it is not in', () => roomB],
  ])('refuses an agent the same way in %s, on both doors', async (_where, room) => {
    const hand = await doors.hand('agent seat', move(room()));
    expect([hand.status, hand.body.code]).toEqual([403, 'person_only']);
    expect(await doors.rest('agent seat', move(room()))).toEqual(hand);
    expect(await doors.invoke('agent seat', move(room()))).toEqual(hand);
  });

  it('answers the owner 404 for a room that is not there, on both doors', async () => {
    const hand = await doors.hand('owner', move('nowhere'));
    expect([hand.status, hand.body.code]).toEqual([404, 'room_not_found']);
    expect(await doors.rest('owner', move('nowhere'))).toEqual(hand);
    expect(await doors.invoke('owner', move('nowhere'))).toEqual(hand);
  });
});

describe('rooms.open answers as its hand route did', () => {
  it.each(ROWS)('%s, opening a channel', async (row) => {
    const [hand, rest, invoke] = [
      await doors.hand(row, openChannel()),
      await doors.rest(row, openChannel()),
      await doors.invoke(row, openChannel()),
    ];
    // Each door opened its own channel, so its name is the one thing that differs.
    const unnamed = ({ body }: typeof hand) => ({ ...body, title: '', slug: '' });
    expect(rest.status).toBe(hand.status);
    expect(unnamed(rest)).toEqual(unnamed(hand));
    expect(unnamed(invoke)).toEqual(unnamed(hand));
    if (row === 'owner' || row === 'agent seat') expect(hand.status).toBe(201);
    expect(hand.body).not.toHaveProperty('created');
    expect(rest.body).not.toHaveProperty('created');
  });

  it('answers 201 for a new direct message and 200 for the same one again', async () => {
    const dm = openChannel({ kind: 'dm', title: 'Ana', members: [ana] });
    const first = await doors.rest('owner', dm);
    const again = await doors.rest('owner', dm);
    expect([first.status, again.status]).toEqual([201, 200]);
    expect(again.body).toEqual(first.body);
    expect(await doors.hand('owner', dm)).toEqual(again);
  });

  it('refuses an agent that brings another agent, on both doors', async () => {
    const write = () => openChannel({ agentPaths: ['/agents/bo'] });
    const hand = await doors.hand('agent seat', write());
    expect(hand.status).toBeGreaterThanOrEqual(400);
    expect(await doors.rest('agent seat', write())).toEqual(hand);
    expect(await doors.invoke('agent seat', write())).toEqual(hand);
  });

  it('answers a bad body 400 before it asks who is calling', async () => {
    for (const door of [doors.hand, doors.rest, doors.invoke]) {
      const answer = await door('unverified', openChannel({ kind: 'nowhere' }));
      expect([answer.status, answer.body.code]).toEqual([400, 'invalid_request']);
    }
  });
});

describe('rooms.rename_author answers as its hand route did', () => {
  it.each(ROWS)('%s, changing the owner’s handle', async (row) => {
    const hand = await doors.hand(row, rename(owner, 'taylor'));
    expect(await doors.rest(row, rename(owner, 'taylor'))).toEqual(hand);
    expect(await doors.invoke(row, rename(owner, 'taylor'))).toEqual(hand);
    if (row === 'agent seat') expect(hand.status).toBe(403);
  });

  it.each([
    ['an author nobody knows', () => rename('nobody-here', 'sam'), 404],
    ['a handle nobody can use', () => rename(owner, '!!'), 400],
    ['a word that calls everyone', () => rename(owner, 'everyone'), 409],
    ['an agent’s handle, at this computer', () => rename(ana, 'ana-two'), 200],
  ])('%s', async (_what, write, status) => {
    const hand = await doors.hand('owner', write());
    expect(hand.status).toBe(status);
    expect(await doors.rest('owner', write())).toEqual(hand);
    expect(await doors.invoke('owner', write())).toEqual(hand);
  });
});

describe('the audit rows', () => {
  /** Ana is not in the test mesh, so the log names her by her folder's digest. */
  const ANA_ACCOUNT = `unregistered:${createHash('sha256').update(ANA_PATH, 'utf8').digest('hex').slice(0, 16)}`;
  const newest = (action: string) =>
    audit.query({ action, limit: 200 }, { kind: 'owner' }).events[0];

  it('names the agent that opened a room, and the room', async () => {
    expect((await doors.rest('agent seat', openChannel())).status).toBe(201);
    const opened = newest('rooms.opened')!;
    expect(opened).toMatchObject({ outcome: 'ok', target: { type: 'room' } });
    expect(opened.actor).toMatchObject({ kind: 'agent', accountId: ANA_ACCOUNT });
  });

  it.each([
    ['rooms.settings_changed', () => change(roomA), () => change(roomB)],
    ['rooms.member_added', () => seat(roomA, { authorId: ana }), () => seat(roomB)],
    ['rooms.member_response_changed', () => respond(roomA), () => respond(roomB)],
  ])('%s names who asked and the room, allowed or refused', async (action, allowed, refused) => {
    await doors.rest('owner', allowed());
    expect(newest(action)).toMatchObject({
      outcome: 'ok',
      actor: { kind: 'person', accountId: readOwnerAccount()!.id },
    });
    expect(JSON.stringify(newest(action)!.target)).toContain(roomA);
    await doors.invoke('agent seat', refused());
    expect(newest(action)).toMatchObject({
      outcome: 'refused',
      error: 'ROOM_NOT_FOUND',
      actor: { kind: 'agent', accountId: ANA_ACCOUNT },
    });
  });
});

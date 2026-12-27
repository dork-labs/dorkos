/**
 * Talking in a room on an install nobody has signed in to (DOR-4978): it works with no sign-in, and
 * leaves no audit row, since whoever is at this computer is the person.
 *
 * Its own file because `room-author-harness.ts` registers an owner up front.
 *
 * @vitest-environment node
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { auditEvents, createDb, runMigrations, type Db } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import request from '@dorkos/test-utils/supertest';
import { env } from '../../env.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { createCapabilityAttributionObserver } from '../../services/core/agent-identity/capability-attribution.js';
import { initAuth } from '../../services/core/auth/index.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { ActivityService } from '../../services/record/activity/activity-service.js';
import { resetAuditTrail } from '../../services/record/audit/audit-trail.js';
import { wireAuditTrail } from '../../services/record/audit/wire-audit-trail.js';
import { createRoomSubsystem, setRoomService } from '../../services/rooms/index.js';
import { roomTalkCapabilities } from '../../services/rooms/manage/room-talk-capabilities.js';
import { viewerOf } from '../../services/rooms/__tests__/room-viewers.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';

const target = swappableServer();
let home: string;
let db: Db;
let room: string;
let entry: string;

beforeAll(() => {
  home = mkdtempSync(path.join(tmpdir(), 'room-talk-no-owner-'));
  initConfigManager(home);
  db = createDb(path.join(home, 'dork.db'));
  runMigrations(db);
  initAuth(db, home);
  const { service } = createRoomSubsystem({ db });
  setRoomService(service);
  const activity = new ActivityService(db);
  wireAuditTrail({ db, activity, installId: 'inst-1', readOwnerAccount: () => null });
  const person = service.authorRegistry.localHuman().id;
  const viewer = viewerOf(service, person);
  room = service.createRoom(
    { kind: 'channel', title: 'Release train', members: [], agentPaths: [] },
    viewer
  ).id;
  entry = service.post(room, viewer, { authorId: person, text: 'The first message' }).id;
  const registry = composeRegistry(
    [{ name: 'rooms', capabilities: roomTalkCapabilities }],
    { logger: noopLogger, roomDeps: { rooms: service } as never },
    createCapabilityAttributionObserver(activity)
  );
  target.mount(
    honoGroupListener({
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: roomTalkCapabilities,
      }),
    })
  );
});
afterAll(() => {
  resetAuditTrail();
  db.$client.close();
  rmSync(home, { recursive: true, force: true });
});

it.each([
  ['rooms.post_message', () => 'entries', () => ({ text: 'hello' })],
  ['rooms.reply_in_thread', () => 'threads', () => ({ rootEntryId: entry, text: 'hello' })],
  ['rooms.toggle_reaction', () => `entries/${entry}/reactions`, () => ({ emoji: '🎉' })],
])('%s lands, and leaves no row', async (_id, at, body) => {
  const before = db.select().from(auditEvents).all().length;
  const send = (roomId: string) =>
    request(target.server)
      .post(`/api/rooms/${roomId}/${at()}`)
      .set('Host', `localhost:${env.DORKOS_PORT}`)
      .send(body());
  expect((await send(room)).status).toBe(202);
  // Refused, so recorded: once its row is in, any row of the first call would be too.
  expect((await send('nowhere')).status).toBe(404);

  const left = () => db.select().from(auditEvents).all().slice(before);
  await vi.waitFor(() => expect(left().length).toBeGreaterThan(0));
  expect(left().map((row) => row.action)).toEqual(['capability.failed']);
});

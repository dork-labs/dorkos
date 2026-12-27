import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { sessionMetadata, type Db } from '@dorkos/db';
import { bindSessionWrite } from '../bind-session-write.js';
import { SessionBirthWriteError, withSessionBirthWrite } from '../session-birth-write.js';
import { RoomStore } from '../../../rooms/room-store.js';
import {
  allocations,
  insertMetadata,
  metadata,
  seatBirth,
  sessionId,
  stamp,
  useBirthDb,
} from './birth-write.fixture.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../../rooms/reseat/required-launch-store.js';

let db: Db;
beforeEach(() => {
  db = createTestDb();
  useBirthDb(db);
});
afterEach(() => db.$client.close());

describe('a room seat birth', () => {
  it('consumes a room seat birth through the room’s runtime bind', () => {
    const context = seatBirth();
    expect(() => withSessionBirthWrite(db, sessionId, context, insertMetadata)).toThrow(
      SessionBirthWriteError
    );
    expect(metadata()).toBeUndefined();
    expect(allocations()).toHaveLength(1);
    expect(
      bindSessionWrite(
        db,
        sessionId,
        'opencode',
        { kind: 'room', externalAuthor: false },
        context.agentPath,
        {},
        {},
        undefined,
        context
      )
    ).toBe(true);
    expect(metadata()).toMatchObject({
      runtime: 'opencode',
      agentPath: context.agentPath,
      launchOrigin: 'room',
      modelLaunchState: 'pending-v1',
    });
    expect(allocations()).toEqual([]);
  });

  it('keeps an existing runtime and leaves no new seat when its proposed id is already used', () => {
    db.insert(sessionMetadata).values({ sessionId, runtime: 'doe', createdAt: stamp }).run();
    const room = new RoomStore(db);
    expect(() => room.bindRoomSession('room', 'author', sessionId, stamp, 'minted')).toThrow(
      'Room seat ID is already in use.'
    );
    expect(room.getRoomSession('room', 'author')).toBeNull();
    expect(metadata()?.runtime).toBe('doe');
    expect(allocations()).toEqual([]);
  });

  it('rolls back the new seat if SQLite does not record its allocation', () => {
    const room = new RoomStore(db);
    db.$client
      .exec(`CREATE TEMP TRIGGER ignore_seat_birth BEFORE INSERT ON session_birth_allocations
      BEGIN SELECT RAISE(IGNORE); END`);
    expect(() => room.bindRoomSession('room', 'author', sessionId, stamp, 'minted')).toThrow(
      'Could not record the new room seat.'
    );
    expect(room.getRoomSession('room', 'author')).toBeNull();
    expect(allocations()).toEqual([]);
  });

  it('removes the pending seat draft when adopting an already bound chat', () => {
    const context = { ...seatBirth(), delivery: 'person-http' } as const;
    withSessionBirthWrite(db, sessionId, context, insertMetadata, 'room-seat-settings');
    expect(metadata()).toMatchObject({ runtime: null, modelLaunchState: 'pending-v1' });
    expect(allocations()).toHaveLength(1);
    db.insert(sessionMetadata)
      .values({
        sessionId: 'existing-chat',
        runtime: 'doe',
        modelLaunchState: 'pending-v1',
        createdAt: stamp,
      })
      .run();
    const room = new RoomStore(db);
    expect(room.rebindRoomSession('room', 'author', sessionId)).toBe(true);
    expect(metadata()?.model).toBe('chosen');
    expect(allocations()).toHaveLength(1);
    expect(room.rebindRoomSession('room', 'author', 'existing-chat')).toBe(true);
    expect(room.getRoomSession('room', 'author')).toBe('existing-chat');
    expect(room.roomSeatBirth('room', 'author', 'existing-chat')).toBeUndefined();
    expect(allocations()).toEqual([]);
    expect(metadata()).toBeUndefined();
    expect(db.select().from(sessionMetadata).all()).toMatchObject([
      { sessionId: 'existing-chat', runtime: 'doe', modelLaunchState: 'pending-v1' },
    ]);
  });
});

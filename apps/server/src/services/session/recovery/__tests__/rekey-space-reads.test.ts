/**
 * A rekey names only computer tables (spec `computer-side-starts-alone` §6, E5): the room seat,
 * a seat's launch requirement and a person draft's saved source are read and moved through the
 * hooks the space hands in, inside the rekey's own transaction. Here the space is a double, so
 * every statement the rekey runs is the computer's own.
 */
import { eq, sessionMetadata, type Db, type DbTransaction } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  provideChatBirthSources,
  provideRequiredLaunches,
  type ChatBirthSources,
  type DraftSourceRow,
} from '@dorkos/shared/turn-start-hooks';
import { beforeEach, describe, expect, it } from 'vitest';
import { RequiredSessionIdentityError } from '../../../../lib/replay/required-session-identity-error.js';
import { assertNoOutstandingRekeyBirth, rekeyNotificationChatMetadata } from '../rekey-metadata.js';

type Tx = Db | DbTransaction;

/** Space tables by SQL name: none may appear in a statement the computer runs. */
const SPACE_TABLES =
  /room_sessions|room_session_retirements|room_seat_launch|session_draft_sources/u;

let db: Db;
let statements: string[];
let roomHeld: Set<string>;
let drafts: Set<string>;
let roomReads: string[];

const draft = (sessionId: string): DraftSourceRow => ({
  sessionId,
  ownerId: 'owner-a',
  sourceKind: 'person-location',
  locationId: 'loc-a',
  registeredAgentId: null,
  sourcePath: '/projects/alpha',
  sourceCreatedAt: '2026-12-01T00:00:00.000Z',
});

beforeEach(() => {
  db = createTestDb();
  statements = [];
  roomHeld = new Set();
  drafts = new Set();
  roomReads = [];
  const client = db.$client as { prepare: (sql: string) => unknown };
  const prepare = client.prepare.bind(client);
  client.prepare = (sql: string) => {
    statements.push(sql);
    return prepare(sql);
  };
  provideRequiredLaunches<Tx>({
    open: () => ({ forSession: () => null, hasOwnedAttempt: () => false }),
    forSessionIn: () => null,
    rekeyIn: () => undefined,
    roomHoldsSessionIn: (_tx, sessionId) => {
      roomReads.push(sessionId);
      return roomHeld.has(sessionId);
    },
  });
  provideChatBirthSources<Tx>({
    draftSource: (_tx: Tx, sessionId: string) =>
      drafts.has(sessionId) ? draft(sessionId) : undefined,
  } as unknown as ChatBirthSources<Tx>);
});

function put(sessionId: string): typeof sessionMetadata.$inferSelect {
  db.insert(sessionMetadata)
    .values({
      sessionId,
      createdAt: '2026-12-01T00:00:00.000Z',
      launchOrigin: 'connector-event',
      modelLaunchState: 'pending-v1',
    })
    .run();
  return db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, sessionId)).get()!;
}

describe('a rekey reads the space only through its hooks', () => {
  it('moves a notification chat while naming no space table', () => {
    const source = put('chat-old');
    statements = [];
    const moved = rekeyNotificationChatMetadata(
      db,
      { from: 'chat-old', to: 'chat-new', source, destination: undefined },
      (_tx, _from, _to, assertUnowned) => assertUnowned(false),
      () => true
    );
    expect(moved).toBe(true);
    expect(roomReads).toEqual(['chat-new']);
    expect(statements.length).toBeGreaterThan(0);
    expect(statements.filter((sql) => SPACE_TABLES.test(sql))).toEqual([]);
  });

  it('refuses a destination a room seat holds, as the space answers it', () => {
    const source = put('chat-old');
    roomHeld.add('chat-new');
    expect(() =>
      rekeyNotificationChatMetadata(
        db,
        { from: 'chat-old', to: 'chat-new', source, destination: undefined },
        (_tx, _from, _to, assertUnowned) => assertUnowned(false),
        () => true
      )
    ).toThrow(RequiredSessionIdentityError);
    expect(
      db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, 'chat-old')).get()
    ).toBeDefined();
  });

  it("refuses a rekey while either id has a person draft's saved source", () => {
    drafts.add('chat-new');
    expect(() => assertNoOutstandingRekeyBirth(db, 'chat-old', 'chat-new')).toThrow(
      RequiredSessionIdentityError
    );
    drafts.clear();
    expect(() => assertNoOutstandingRekeyBirth(db, 'chat-old', 'chat-new')).not.toThrow();
  });
});

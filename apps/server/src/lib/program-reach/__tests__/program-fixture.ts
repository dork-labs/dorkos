/**
 * Programs and seats in a real test database, for the reach tests (DOR-5325).
 */
import { createTestDb } from '@dorkos/test-utils/db';
import type { Db } from '@dorkos/db';
import type { TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import { installProgramReach, programReachStoreFor } from '../program-reach.js';

/** A key as Better Auth stores it, with the row its owner set, if any. */
export interface FixtureKey {
  readonly id: string;
  readonly row?: {
    reach: 'own' | 'all';
    levelJson?: string;
    wordsTrusted?: boolean;
    /** Files on this computer; left out for a key whose owner was never asked. */
    files?: boolean;
  };
}

/**
 * A fresh database holding these keys and seats, installed as the doors' store.
 *
 * @param keys - The keys, each with its row when it has one.
 * @param seats - The seats: a caller key and the chat it opened.
 * @param savedKeyId - The command line's saved key, if one of these.
 */
export function installPrograms(
  keys: readonly FixtureKey[],
  seats: readonly { callerKey: string; sessionId: string }[] = [],
  savedKeyId?: string
): Db {
  const db = createTestDb();
  const addKey = db.$client.prepare(
    `INSERT INTO apikey (id, name, start, prefix, reference_id, key, created_at, updated_at)
     VALUES (?, ?, 'dk_x', 'dk_', 'owner-1', ?, 1, 1)`
  );
  const addRow = db.$client.prepare(
    `INSERT INTO program_callers (key_id, level_json, words_trusted, reach, files, updated_at)
     VALUES (?, ?, ?, ?, ?, 'now')`
  );
  for (const key of keys) {
    addKey.run(key.id, key.id, `hash-${key.id}`);
    if (key.row) {
      const { levelJson, wordsTrusted, reach, files } = key.row;
      const stored = files === undefined ? null : Number(files);
      addRow.run(key.id, levelJson ?? null, wordsTrusted ? 1 : 0, reach, stored);
    }
  }
  // D5's seat table has no numbered migration on this stack yet (the lead numbers it when
  // that change opens), so a database without it gets the columns the doors read.
  db.$client.exec(
    `CREATE TABLE IF NOT EXISTS agent_send_seats (id text PRIMARY KEY, agent_id text NOT NULL,
       caller_kind text NOT NULL, caller_key text NOT NULL, conversation_key text,
       session_id text NOT NULL UNIQUE, created_at text NOT NULL, last_used_at text NOT NULL)`
  );
  const addSeat = db.$client.prepare(
    `INSERT INTO agent_send_seats (id, agent_id, caller_kind, caller_key, conversation_key, session_id, created_at, last_used_at)
     VALUES (?, 'agent-1', ?, ?, NULL, ?, 'now', 'now')`
  );
  seats.forEach((seat, index) =>
    addSeat.run(`seat-${index}`, seat.callerKey.split(':')[0], seat.callerKey, seat.sessionId)
  );
  installProgramReach(programReachStoreFor(db, () => savedKeyId));
  return db;
}

/** A program key's request user, as the session gate resolves one. */
export function keyUser(keyId: string) {
  return { userId: 'owner-1', credential: 'api-key' as const, credentialId: keyId };
}

/**
 * Every key reaches all chats and has files, at the lowest level: for a test of a door's own answer to a key, which
 * the reach would otherwise answer first. Undo with `installProgramReach(null)`.
 *
 * @param level - Every key's level, for a door the level would otherwise answer first.
 */
export function everyKeyReachesAll(level: TurnPermissionLevel | null = null): void {
  installProgramReach({
    setting: () => ({ reach: 'all', level, wordsTrusted: false, files: true }),
    seated: () => new Set(),
    savedKeyId: () => undefined,
  });
}

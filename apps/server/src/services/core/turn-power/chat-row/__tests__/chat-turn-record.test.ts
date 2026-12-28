/**
 * A teammate's limit outlives a restart (DOR-5752): the chat's latest turn keeps its teammates on
 * the chat's row, and a turn DorkOS starts on its own after a restart (a sign-in resume, an
 * account's resume, a wake for work a restart cut short) reads them there when this process ran
 * no turn on the chat. Each "boot" is a fresh copy of the modules over the same database.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { Db } from '@dorkos/db';
import '../../../../../__tests__/setup/reaches-a-turn.js';

/** A new process over `db`: nothing in memory, the same rows. */
async function boot(db: Db) {
  vi.resetModules();
  const record = await import('../chat-turn-record.js');
  record.setChatTurnRecordDb(db);
  return {
    ...record,
    ...(await import('../../carry-on-ceiling.js')),
    ...(await import('../../__tests__/teammate-turn.fixture.js')),
  };
}

afterEach(async () => {
  (await import('../chat-turn-record.js')).setChatTurnRecordDb(undefined);
  vi.resetModules();
});

it('keeps a teammate’s limit on a wake after a restart', async () => {
  // Purpose (Security): fails if a wake after a restart runs outside the teammate's limit.
  const db = createTestDb();
  const first = await boot(db);
  await first.ranUnder('chat-lane', first.TEAMMATE_LIMIT);
  expect(first.ceilingForCarryOn('chat-lane')).toMatchObject({
    permissionCeiling: first.TEAMMATE_LIMIT,
  });

  const after = await boot(db);
  expect(after.ceilingForCarryOn('chat-lane')).toMatchObject({
    permissionCeiling: after.TEAMMATE_LIMIT,
  });
  expect(after.ceilingForAutomaticMove('chat-lane')).toEqual(after.TEAMMATE_LIMIT);
});

it('drops it once the owner’s own turn ends the chain, restart or not', async () => {
  const db = createTestDb();
  const first = await boot(db);
  await first.ranUnder('chat-owner', first.TEAMMATE_LIMIT);
  await first.ranUnder('chat-owner');
  const after = await boot(db);
  expect(after.ceilingForCarryOn('chat-owner')).toEqual({ continues: true });
  expect(after.storedTeammatesOf('chat-owner')).toBeUndefined();
});

it('keeps a teammate’s words a running turn read mid-turn', async () => {
  // Purpose (Security): fails if a mark added mid-turn reaches memory only, not the row.
  const db = createTestDb();
  const first = await boot(db);
  await first.ranUnder('chat-mid');
  const { markRunningTurn } = await import('../../turn-levels.js');
  markRunningTurn('chat-mid', { teammate: [{ roomId: 'room-ops', authorId: 'author-priya' }] });
  const after = await boot(db);
  expect(after.ceilingForCarryOn('chat-mid')).toMatchObject({
    permissionCeiling: after.TEAMMATE_LIMIT,
  });
});

it('writes the row again for a turn under the chat’s other id', async () => {
  // Purpose: fails if the write cache, keyed by one id, skips a write another id's turn needs.
  const db = createTestDb();
  const first = await boot(db);
  const { linkSessionId } = await import('../../../../session/resolution/session-key-registry.js');
  linkSessionId('chat-born', 'chat-sdk');
  await first.ranUnder('chat-born', first.TEAMMATE_LIMIT);
  await first.ranUnder('chat-sdk');
  await first.ranUnder('chat-born', first.TEAMMATE_LIMIT);
  expect(first.storedTeammatesOf('chat-sdk')).toEqual([
    { roomId: 'room-ops', authorId: 'author-priya' },
  ]);
});

it('holds the wake when the row cannot be read, and never throws', async () => {
  const db = createTestDb();
  const first = await boot(db);
  await first.ranUnder('chat-bad', first.TEAMMATE_LIMIT);
  expect(first.storedTeammatesOf('chat-bad')).toHaveLength(1);
  db.$client.exec(`UPDATE session_metadata SET last_turn_teammates = 'not json'`);
  const after = await boot(db);
  expect(after.storedTeammatesOf('chat-bad')).toBe(after.TEAMMATES_UNREADABLE);
  expect(after.ceilingForCarryOn('chat-bad')).toEqual({
    permissionCeiling: 'runtime-default',
    continues: true,
  });
});

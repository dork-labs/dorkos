/**
 * The saved origin records when the database fails for a moment: what a chat is taken to be must
 * never get cleaner because a row could not be read or written.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  forgetCachedOrigins,
  originRecordOf,
  saveOriginRecord,
  setChainOriginDb,
} from '../chain-origin/origin-records.js';
import {
  chainOriginOf,
  noteSavedOriginAtStart,
  noteSavedRoomOrigin,
} from '../chain-origin/saved-origins.js';

type StartOpts = Parameters<typeof noteSavedOriginAtStart>[1];
type StartLevel = Parameters<typeof noteSavedOriginAtStart>[2];

const CHAT = 'origin-records-chat';
const TEAMS = { origin: 'team', strangerRan: false, history: 'born' } as const;

let db: Db;

function failing(): never {
  throw new Error('database is locked');
}

beforeEach(() => {
  db = createTestDb();
  setChainOriginDb(db);
});

afterEach(() => {
  setChainOriginDb(undefined);
  vi.restoreAllMocks();
});

describe('a chat a stranger ran in', () => {
  beforeEach(() => {
    saveOriginRecord(CHAT, { origin: 'stranger', strangerRan: true, history: 'born' });
    forgetCachedOrigins();
  });

  it('stays a stranger’s when its row could not be read before the next turn was saved', () => {
    const select = vi.spyOn(db, 'select').mockImplementation(failing);
    expect(originRecordOf(CHAT)?.history).toBe('unproven');
    saveOriginRecord(CHAT, TEAMS);
    select.mockRestore();

    expect(chainOriginOf(CHAT)).toBe('stranger');
    forgetCachedOrigins();
    expect(chainOriginOf(CHAT)).toBe('stranger');
  });

  it('is never the team’s when its row could be neither read nor written', () => {
    const select = vi.spyOn(db, 'select').mockImplementation(failing);
    const insert = vi.spyOn(db, 'insert').mockImplementation(failing);
    saveOriginRecord(CHAT, TEAMS);
    select.mockRestore();
    insert.mockRestore();

    expect(chainOriginOf(CHAT)).toBe('unknown');
    saveOriginRecord(CHAT, TEAMS);
    expect(chainOriginOf(CHAT)).toBe('stranger');
  });
});

it('keeps a chat the team’s through a failed save when its row was known', () => {
  saveOriginRecord(CHAT, TEAMS);
  const insert = vi.spyOn(db, 'insert').mockImplementation(failing);
  saveOriginRecord(CHAT, TEAMS);
  insert.mockRestore();
  expect(chainOriginOf(CHAT)).toBe('team');
});

describe('a room turn the server cut short and starts again', () => {
  /** Run it again after a restart, on posts that are all the team's. */
  function carryOn(continues: boolean): void {
    forgetCachedOrigins();
    noteSavedRoomOrigin('turn-again', 'team');
    const roomTurn = { turnId: 'turn-again', roomId: 'room-garden' };
    const opts = { roomTurn, ...(continues ? { continues: true } : {}) } as StartOpts;
    noteSavedOriginAtStart(CHAT, opts, { mode: 'acceptEdits' } as unknown as StartLevel);
  }

  it('stays unplaced when unplaced words were steered into it', () => {
    saveOriginRecord(CHAT, { ...TEAMS, origin: 'unknown' });
    carryOn(true);
    expect(chainOriginOf(CHAT)).toBe('unknown');
  });

  it('stays the team’s when it was, and a turn that carries nothing on is judged alone', () => {
    saveOriginRecord(CHAT, TEAMS);
    carryOn(true);
    expect(chainOriginOf(CHAT)).toBe('team');
    saveOriginRecord(CHAT, { ...TEAMS, origin: 'unknown' });
    carryOn(false);
    expect(chainOriginOf(CHAT)).toBe('team');
  });
});

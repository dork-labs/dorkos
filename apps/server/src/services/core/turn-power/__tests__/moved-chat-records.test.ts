/**
 * A fresh chat that continues another keeps the old chat's records after its own clean turns, by
 * each way a chat moves. Real rows and the real turn seam; only the runtime's stream stands in.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { eq, sessionMetadata, type Db } from '@dorkos/db';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { sendingChatHolds } from '../chat-outside-words.js';
import {
  carryBridgedSender,
  movedChatRecord,
  noteBridgedSender,
  noteTurnHold,
  setContinuationHoldDb,
  storedKeyLimitOf,
  turnHoldOf,
  writeMovedSeatRecord,
} from '../continuation-hold.js';
import { noteOwnersCleanSend } from '../held-chat-mark.js';
import { noteReadMark, resetLiveOutsiderTurns } from '../live-outsider-turns.js';
import { carryAccountMoveMarks, carryMovedChatMarks, carrySummaryMarks } from '../seat-marks.js';
import { recordTurnLevels } from '../turn-levels.js';

let db: Db;

let sent = 0;

/** One clean turn the owner sends, through the seam every runtime is wrapped in. */
async function cleanTurn(sessionId: string): Promise<void> {
  const messageId = `message-${++sent}`;
  noteOwnersCleanSend(messageId, sessionId);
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
  for await (const _event of runtime.sendMessage(sessionId, 'hi', { messageId })) {
    // drain
  }
}

/** A chat's row, as its first turn left it. */
function chat(sessionId: string, launchOrigin: 'relay-binding' | 'interactive'): void {
  const createdAt = new Date().toISOString();
  db.insert(sessionMetadata).values({ sessionId, createdAt, launchOrigin }).run();
}

/** Each way a chat moves, by what it carries. */
const MOVES = {
  seat: (from: string, to: string) => {
    // As `replaceRoomSeat` does for a move that carries the summary.
    carrySummaryMarks(from, to);
    db.transaction((tx) => writeMovedSeatRecord(tx, from, to), { behavior: 'immediate' });
  },
  account: (from: string, to: string) => {
    // As `carryOverSession` does: the row in its own transaction, then the marks.
    db.insert(sessionMetadata)
      .values({ sessionId: to, createdAt: new Date().toISOString(), ...movedChatRecord(from) })
      .run();
    carryAccountMoveMarks(from, to);
  },
  runtime: (from: string, to: string) =>
    db.transaction((tx) => carryMovedChatMarks(tx, from, to), { behavior: 'immediate' }),
} as const;

beforeEach(() => {
  db = createTestDb();
  setContinuationHoldDb(db);
});

afterEach(() => {
  setContinuationHoldDb(undefined);
  resetLiveOutsiderTurns();
});

describe.each(Object.entries(MOVES))('a chat continued by a %s move', (name, move) => {
  it('keeps the record of who wrote on its connection past a clean turn', async () => {
    const [from, to] = [`${name}-linked`, `${name}-linked-new`];
    chat(from, 'relay-binding');
    noteBridgedSender(from, { marked: true, bridged: true });
    await cleanTurn(from);
    expect(sendingChatHolds(from, true)).toBe(true);

    move(from, to);
    await cleanTurn(to);

    expect(sendingChatHolds(to, true)).toBe(true);
  });

  it('keeps the record of a page it read past a clean turn', async () => {
    const [from, to] = [`${name}-page`, `${name}-page-new`];
    chat(from, 'interactive');
    await cleanTurn(from);
    noteReadMark(from, undefined);
    await cleanTurn(from);
    expect(sendingChatHolds(from, true)).toBe(true);

    move(from, to);
    await cleanTurn(to);

    expect(sendingChatHolds(to, true)).toBe(true);
  });

  it('keeps a key’s limit beside the hold', () => {
    const [from, to] = [`${name}-key`, `${name}-key-new`];
    const limit = { asks: 'always', reach: 'read', byKey: true } as const;
    chat(from, 'interactive');
    db.update(sessionMetadata)
      .set({ lastTurnLimit: JSON.stringify(limit) })
      .run();
    noteTurnHold(from, true);

    move(from, to);

    expect(turnHoldOf(to).held).toBe(true);
    expect(storedKeyLimitOf(to)).toEqual(storedKeyLimitOf(from));
    expect(storedKeyLimitOf(to)).toMatchObject(limit);
  });

  it('adds nothing for a chat with only the team’s words', async () => {
    const [from, to] = [`${name}-team`, `${name}-team-new`];
    chat(from, 'interactive');
    await cleanTurn(from);

    move(from, to);
    await cleanTurn(to);

    expect(sendingChatHolds(to, true)).toBe(false);
  });
});

/** What a chat's row says of who wrote on its connection. */
function senderOf(sessionId: string): string | null | undefined {
  return db
    .select({ sender: sessionMetadata.bridgedSender })
    .from(sessionMetadata)
    .where(eq(sessionMetadata.sessionId, sessionId))
    .get()?.sender;
}

const STRANGER_TURN = { marked: true, bridged: true };
const VOUCHED_TURN = { marked: false, bridged: true };

describe('what a fresh chat keeps of who wrote in the one it continues', () => {
  it('keeps nothing when only a vouched sender wrote on the connection', () => {
    chat('vouched', 'relay-binding');
    noteBridgedSender('vouched', VOUCHED_TURN, true);
    expect(movedChatRecord('vouched')).toEqual({});
  });

  it('counts a connection chat with no record as carried', () => {
    chat('no-record', 'relay-binding');
    expect(movedChatRecord('no-record')).toEqual({ lastTurnHeld: true, bridgedSender: 'carried' });
  });

  it('does not carry an old record on a chat no connection started', () => {
    chat('unlinked', 'interactive');
    db.update(sessionMetadata).set({ bridgedSender: 'stranger' }).run();
    expect(movedChatRecord('unlinked')).toEqual({});
  });

  it('keeps it through a second move, a rename and any later turn', () => {
    chat('first', 'relay-binding');
    noteBridgedSender('first', STRANGER_TURN);
    MOVES.runtime('first', 'second');
    MOVES.account('second', 'third');
    carryBridgedSender('third', 'renamed');
    expect(senderOf('renamed')).toBe('carried');

    noteBridgedSender('renamed', VOUCHED_TURN, true);
    setContinuationHoldDb(db);
    noteBridgedSender('renamed', STRANGER_TURN);
    expect(senderOf('renamed')).toBe('carried');
  });

  it('keeps the teammates and the key limit of the latest turn, with no hold added', () => {
    chat('limits', 'interactive');
    const lastTurnTeammates = JSON.stringify([{ roomId: 'room-a', authorId: 'author-a' }]);
    const lastTurnLimit = JSON.stringify({ asks: 'always', reach: 'read', byKey: true });
    db.update(sessionMetadata).set({ lastTurnTeammates, lastTurnLimit }).run();
    expect(movedChatRecord('limits')).toEqual({ lastTurnTeammates, lastTurnLimit });
  });

  it('throws when the old chat’s rows cannot be read', () => {
    db.$client.exec('ALTER TABLE session_metadata RENAME TO session_metadata_gone');
    expect(() => movedChatRecord('any')).toThrow();
  });
});

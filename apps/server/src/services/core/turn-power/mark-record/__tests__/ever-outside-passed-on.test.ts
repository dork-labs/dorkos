/**
 * A chat's saved record of where it took outside words from goes with its words to another chat.
 * It is a record only: a copy marks no turn, holds no message and leaves a clean chat clean.
 * Every chat here reads a page, then runs a clean turn, before its words are passed on.
 *
 * @vitest-environment node
 */
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import { eq, sessionMetadata, type Db } from '@dorkos/db';
import { initBoundary } from '../../../../../lib/boundary.js';
import { sessionProcessControl } from '../../../../../routes/session-process-control.js';
import {
  rowsHoldOf,
  senderCeilingJson,
} from '../../../../conversations/chat-messages/chat-message-ceiling.js';
import { resetSessionKeys } from '../../../../session/resolution/session-key-registry.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../agent-identity/__tests__/agent-home-fixture.js';
import { markCallerTurnReadingChats } from '../../../capabilities/mark-caller-turn.js';
import { runtimeRegistry } from '../../../runtime-registry.js';
import { wholeChatIsClean } from '../../chat-outside-words.js';
import { noteBridgedSender, setContinuationHoldDb } from '../../continuation-hold.js';
import { resetLiveOutsiderTurns } from '../../live-outsider-turns.js';
import { carryMovedChatMarks, carrySessionMarks } from '../../seat-marks.js';
import { marksOf, passedOnLevelOf } from '../../turn-levels.js';
import { everOutsideOf, setEverOutsideDb } from '../ever-outside.js';
import { PAGE, WREN, ownersTurn, readThenCleanTurn, restart, turn } from './whole-chat-fixture.js';

const SAVED_PAGE = { kind: 'web', host: 'example.com', soleHost: true };

let db: Db;
let counter = 0;
const fresh = () => `passed-${(counter += 1)}`;

/** A person forks a chat, through the door the app calls. */
async function fork(chat: string): Promise<string> {
  const forked = fresh();
  const runtime = new FakeAgentRuntime('claude-code');
  runtime.forkSession.mockResolvedValue({ id: forked } as never);
  vi.spyOn(runtimeRegistry, 'resolveForSession').mockResolvedValue(runtime as never);
  const control = sessionProcessControl(undefined, (() => true) as never, () => false);
  const answer = await control.fork(chat, {
    launcher: { kind: 'person' },
    cwd: tmpdir(),
  } as never);
  expect(answer).toMatchObject({ id: forked });
  return forked;
}

/** A person continues a chat on another runtime, as the move's transaction does. */
async function continued(chat: string): Promise<string> {
  const next = fresh();
  db.transaction((tx) => carryMovedChatMarks(tx, chat, next));
  return next;
}

/** A chat messages another, and the message is read as its launch reads it. */
async function messaged(chat: string): Promise<string> {
  const to = fresh();
  const ceilingJson = senderCeilingJson(
    { turnLevelOf: passedOnLevelOf },
    { sessionId: chat, agentPath: WREN }
  );
  const row = { ceilingJson, fromAgentPath: WREN, fromSessionId: chat, toSessionId: to };
  // The copy is a record: the message still carries no hold.
  expect(rowsHoldOf([row])).toBe(false);
  return to;
}

/** `chat_read` of a chat, in another chat's turn. */
async function readBy(reader: string, chat: string): Promise<void> {
  await turn(reader);
  const caller = { sessionId: reader, identity: { agentPath: WREN } };
  markCallerTurnReadingChats(caller, [chat], 'chat.read');
}

beforeEach(async () => {
  await initBoundary(tmpdir());
  registerTestHomes([WREN]);
  db = createTestDb();
  setContinuationHoldDb(db);
  restart(db);
});
afterEach(() => {
  setEverOutsideDb(undefined);
  setContinuationHoldDb(undefined);
  resetLiveOutsiderTurns();
  resetSessionKeys();
  clearTestHomes();
  vi.restoreAllMocks();
});

describe('a chat’s saved record goes with its words', () => {
  it.each([
    ['a fork', fork],
    ['a chat that continues it on another runtime', continued],
    ['a chat it messages', messaged],
  ] as const)('after a restart, to %s, and marks no turn there', async (_what, pass) => {
    const chat = fresh();
    await readThenCleanTurn(chat, PAGE);
    restart(db);
    await turn(chat);
    const next = await pass(chat);
    expect(everOutsideOf(next)).toEqual([SAVED_PAGE]);
    await turn(next);
    expect(marksOf(next, WREN).outsider).not.toBe(true);
    expect(wholeChatIsClean(next, WREN)).toBe(false);
  });

  it.each([
    ['a fork', fork],
    ['a chat that continues it on another runtime', continued],
  ] as const)('with no restart, to %s', async (_what, pass) => {
    const chat = fresh();
    await readThenCleanTurn(chat, PAGE);
    expect(everOutsideOf(await pass(chat))).toEqual([SAVED_PAGE]);
  });

  it('and on again, to a chat that reads the one it messaged', async () => {
    const [chat, reader] = [fresh(), fresh()];
    await readThenCleanTurn(chat, PAGE);
    restart(db);
    await turn(chat);
    const middle = await messaged(chat);
    await turn(middle);
    await readBy(reader, middle);
    expect(everOutsideOf(reader)).toEqual([SAVED_PAGE]);
  });
});

describe('after a restart, a chat’s own saved record is what another chat’s record takes', () => {
  it.each([
    [
      'a chat that reads it',
      async (chat: string) => {
        const reader = fresh();
        await readBy(reader, chat);
        // The read itself still marks: this process no longer knows what the chat took.
        expect(marksOf(reader, WREN).outsider).toBe(true);
        return reader;
      },
    ],
    [
      'the chat that replaces it',
      async (chat: string) => {
        const next = fresh();
        carrySessionMarks(chat, next);
        return next;
      },
    ],
  ] as const)('for %s: nothing from a clean chat, the page from the other', async (_what, pass) => {
    const [clean, page] = [fresh(), fresh()];
    await turn(clean);
    await readThenCleanTurn(page, PAGE);
    restart(db);
    const [fromClean, fromPage] = [await pass(clean), await pass(page)];
    expect(everOutsideOf(fromClean)).toEqual([]);
    expect(everOutsideOf(fromPage)).toEqual([SAVED_PAGE]);
    restart(db);
    await ownersTurn(fromClean);
    expect(wholeChatIsClean(fromClean, WREN)).toBe(true);
  });
});

describe('a chat’s stored launch origin counts in what it passes on', () => {
  /** A chat with no saved record, started the way `launchOrigin` says. */
  function startedBy(launchOrigin: string): string {
    const chat = fresh();
    const now = '2026-12-29T00:00:00.000Z';
    db.insert(sessionMetadata).values({ sessionId: chat, launchOrigin, createdAt: now }).run();
    return chat;
  }

  it.each(['outside-sender', 'connector-event', 'relay-binding'])(
    'an unknown source from a chat %s started, to a fork, a continued chat and a message',
    async (origin) => {
      for (const pass of [fork, continued, messaged]) {
        const next = await pass(startedBy(origin));
        expect(everOutsideOf(next), pass.name).toEqual([{ kind: 'unknown' }]);
      }
    }
  );

  it('and in whether the chat itself is clean, a vouched bridged one still is', async () => {
    for (const origin of ['outside-sender', 'connector-event', 'relay-binding']) {
      const chat = startedBy(origin);
      await ownersTurn(chat);
      expect(wholeChatIsClean(chat, WREN), origin).toBe(false);
    }
    const owners = startedBy('relay-binding');
    noteBridgedSender(owners, { bridged: true, marked: false }, true);
    await ownersTurn(owners);
    expect(wholeChatIsClean(owners, WREN)).toBe(true);
  });

  it('an unknown source from a chat that continues one with outside words, kept by its reader', async () => {
    // Purpose: such a chat can have no saved record of its own, only what its row says.
    const [chat, reader] = [startedBy('person'), fresh()];
    db.update(sessionMetadata)
      .set({ bridgedSender: 'carried' })
      .where(eq(sessionMetadata.sessionId, chat))
      .run();
    await readBy(reader, chat);
    restart(db);
    await ownersTurn(reader);
    expect(everOutsideOf(reader)).toEqual([{ kind: 'unknown' }]);
    expect(wholeChatIsClean(reader, WREN)).toBe(false);
  });

  it('nothing from the owner’s own bridged chat, or one a person or an agent started', async () => {
    const owners = startedBy('relay-binding');
    noteBridgedSender(owners, { bridged: true, marked: false }, true);
    for (const chat of [owners, startedBy('person'), startedBy('agent-launch')])
      expect(everOutsideOf(await continued(chat))).toEqual([]);
  });
});

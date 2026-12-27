/**
 * What a turn that picks a chat up on its own after a restart runs under (`carry-on-ceiling.ts`),
 * through the real turn seam and the chat's row: the limit of the turn it carries on, and its mark.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sessionMetadata, type Db } from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import type { MessageOpts, TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { boundAfterRestart } from '../../../runs/recovery/continue-after-restart.js';
import { resetMessageDispatcher } from '../../../session/message-dispatcher.js';
import { subscribeRuntimeTurns } from '../../../session/runtime-turns/runtime-turn.js';
import { getOrCreateProjector } from '../../../session/session-state-projector.js';
import { ceilingForCarryOn } from '../carry-on-ceiling.js';
import { setChatTurnRecordDb } from '../chat-row/chat-turn-record.js';
import { mergedHolds, storedLimitOf } from '@dorkos/shared/merged-holds';
import { chatHeldStrangerWords, noteTurnHold, writeMovedChatHold } from '../continuation-hold.js';
import { resetLiveOutsiderTurns } from '../live-outsider-turns.js';
import { lastTurnLevelOf, markRunningTurnOutsider, marksOf } from '../turn-levels.js';
import { TEAMMATE_LIMIT, ranUnder, ranWith } from './teammate-turn.fixture.js';

const FULL = { asks: 'never', reach: 'everything' };
const EDITS: TurnPermissionCeiling = { asks: 'when-risky', reach: 'edit' };
const HOLD: MessageOpts = {
  permissionCeiling: 'runtime-default',
  continuationHold: true,
  continues: true,
};
const MARKED: MessageOpts = { carriedMarks: { outsider: true }, continues: true };
/** A hold an earlier process left: it carries the mark, which only that process still knew. */
const HELD: MessageOpts = { ...HOLD, ...MARKED };

let db: Db;
let counter = 0;
const fresh = () => `carry-on-${(counter += 1)}`;

/** A new process: the same rows, none of the caches the chat's row is kept in. */
function restart(): void {
  setChatTurnRecordDb(db);
  resetLiveOutsiderTurns();
}

/** DorkOS continues the turn the restart cut. Answers the chat's bound it starts from. */
async function carriedOn(chat: string) {
  const bound = ceilingForCarryOn(chat);
  await ranWith(chat, boundAfterRestart(bound));
  return bound;
}

/**
 * The agent opens a turn of its own in the process the last turn left running, as when a helper
 * reports. Answers the level its tool calls are judged at while it runs.
 */
async function agentOpensTurn(chat: string) {
  const runtime = new FakeAgentRuntime();
  const projector = getOrCreateProjector(chat);
  const stop = subscribeRuntimeTurns(runtime);
  let during: ReturnType<typeof lastTurnLevelOf>;
  async function* turn(): AsyncGenerator<StreamEvent> {
    during = { ...lastTurnLevelOf(chat)!, ...marksOf(chat, undefined) };
    yield { type: 'done', data: { sessionId: chat } } as StreamEvent;
  }
  runtime.emitRuntimeTurn(chat, turn());
  await vi.waitFor(() =>
    expect(projector.replayFrom(0).some((event) => event.type === 'turn_end')).toBe(true)
  );
  stop?.();
  resetMessageDispatcher();
  return during;
}

const limitOf = (chat: string) =>
  db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, chat)).get()?.lastTurnLimit;

beforeEach(() => {
  db = createTestDb();
  restart();
});
afterEach(() => {
  setChatTurnRecordDb(undefined);
  resetLiveOutsiderTurns();
});

describe('a turn that read outside words midway', () => {
  it('is carried on at its own power, and stays marked, through two restarts', async () => {
    // Purpose: fails if a restart makes the chat ask for work it did not ask for before, or if a
    // second one loses the mark that keeps protected actions waiting for a person.
    const chat = fresh();
    await ranUnder(chat);
    markRunningTurnOutsider(chat);
    for (const _ of [1, 2]) {
      restart();
      expect(await carriedOn(chat)).toEqual(MARKED);
      expect(lastTurnLevelOf(chat)).toEqual({ ...FULL, outsider: true });
    }
  });

  it('is carried on inside the limit it ran under, never above it', async () => {
    // Purpose: a limited turn keeps its limit, on the first restart and on later ones.
    const chat = fresh();
    await ranUnder(chat, EDITS);
    markRunningTurnOutsider(chat);
    for (const _ of [1, 2]) {
      restart();
      expect(await carriedOn(chat)).toEqual({ permissionCeiling: EDITS, ...MARKED });
      expect(lastTurnLevelOf(chat)).toMatchObject({ asks: 'when-risky', reach: 'edit' });
    }
  });

  it('keeps a teammate’s limit, said once however often it is carried on', async () => {
    const chat = fresh();
    await ranUnder(chat, TEAMMATE_LIMIT);
    markRunningTurnOutsider(chat);
    for (const _ of [1, 2, 3]) {
      restart();
      expect(await carriedOn(chat)).toEqual({ permissionCeiling: TEAMMATE_LIMIT, ...MARKED });
    }
  });
});

describe('a turn whose start held it below its chat', () => {
  // The chat is stored at Full autonomy; a schedule or a relay delivery sends a mode of its own.
  it.each<[string, MessageOpts, object]>([
    ['a schedule’s mode', { permissionMode: 'acceptEdits' }, { permissionCeiling: EDITS }],
    [
      'a mode, beside a limit',
      { permissionMode: 'acceptEdits', permissionCeiling: { ...FULL } as never },
      { permissionCeiling: [FULL, EDITS] },
    ],
    ['Full autonomy itself', { permissionMode: 'bypassPermissions', unattended: true }, {}],
  ])('is carried on under %s, with no mode of its own', async (_name, opts, bound) => {
    const chat = fresh();
    await ranWith(chat, opts);
    markRunningTurnOutsider(chat);
    for (const _ of [1, 2]) {
      restart();
      expect(await carriedOn(chat)).toEqual({ ...bound, ...MARKED });
    }
  });

  it('is held when its mode cannot be read', async () => {
    const chat = fresh();
    await ranWith(chat, { permissionMode: 'a-mode-since-removed' });
    markRunningTurnOutsider(chat);
    restart();
    expect(ceilingForCarryOn(chat)).toEqual(HELD);
  });
});

describe('a turn that is still held', () => {
  it.each<[string, TurnPermissionCeiling]>([
    ['a stranger started', 'runtime-default'],
    ['a stranger started, beside another limit', ['runtime-default', { ...FULL } as never]],
    ['nobody vouched for', []],
  ])('one %s, through two restarts', async (_name, ceiling) => {
    // Purpose: it keeps asking, and stays marked. A limit beside the hold is kept too.
    const chat = fresh();
    await ranUnder(chat, ceiling);
    const kept = Array.isArray(ceiling) && ceiling.length > 0 ? { permissionCeiling: ceiling } : {};
    for (const _ of [1, 2]) {
      restart();
      expect(await carriedOn(chat)).toEqual({ ...HELD, ...kept });
      expect(lastTurnLevelOf(chat)).toMatchObject({ asks: 'always', outsider: true });
    }
  });

  it('one that any wake picks up, the second in the same process too', async () => {
    // Purpose: every wake after a restart keeps the hold and the mark.
    const chat = fresh();
    await ranUnder(chat, 'runtime-default');
    restart();
    for (const _ of [1, 2]) {
      await ranWith(chat, ceilingForCarryOn(chat));
      expect(lastTurnLevelOf(chat)).toMatchObject({ asks: 'always', outsider: true });
    }
  });

  it('one that another held turn followed, or a move to a new chat, until a turn is free', async () => {
    // Purpose: fails if this process forgets that an earlier one left the hold once it writes its own.
    const chat = fresh();
    const moved = fresh();
    await ranUnder(chat, 'runtime-default');
    restart();
    await ranUnder(chat, 'runtime-default');
    expect(ceilingForCarryOn(chat)).toEqual(HELD);
    db.transaction((tx) => writeMovedChatHold(tx, chat, moved, true));
    expect(ceilingForCarryOn(moved)).toEqual(HELD);
    noteTurnHold(chat, false); // what the owner's own clean message leaves
    await ranUnder(chat, 'runtime-default');
    expect(ceilingForCarryOn(chat)).toEqual(HOLD);
  });

  it('one a room moved to a new chat, which had no hold of its own', async () => {
    // Purpose: fails if the new chat forgets, after another restart, what the turn carried into it.
    const chat = fresh();
    await ranWith(chat, HELD);
    restart();
    expect(ceilingForCarryOn(chat)).toEqual(HELD);
  });

  it('one that followed a turn with no limit', async () => {
    // Purpose: the latest turn's limit is the one that counts.
    const chat = fresh();
    await ranUnder(chat);
    markRunningTurnOutsider(chat);
    await ranUnder(chat, 'runtime-default');
    restart();
    expect(ceilingForCarryOn(chat)).toEqual(HELD);
  });

  it.each([true, false])('one whose hold could not be saved (held before: %s)', async (before) => {
    // Purpose: this process still knows the turn was held.
    const chat = fresh();
    await ranUnder(chat);
    if (before) markRunningTurnOutsider(chat);
    db.$client.exec('ALTER TABLE session_metadata RENAME TO gone');
    await ranUnder(chat, 'runtime-default');
    db.$client.exec('ALTER TABLE gone RENAME TO session_metadata');
    expect(ceilingForCarryOn(chat)).toEqual(HOLD);
  });

  it('one whose hold was saved only on a retry, after a restart too', async () => {
    // Purpose: fails if the row of the freer turn before it is trusted once this process is gone.
    const chat = fresh();
    await ranUnder(chat);
    markRunningTurnOutsider(chat);
    vi.useFakeTimers();
    try {
      db.$client.exec('ALTER TABLE session_metadata RENAME TO gone');
      await ranUnder(chat, 'runtime-default');
      vi.advanceTimersByTime(300);
      db.$client.exec('ALTER TABLE gone RENAME TO session_metadata');
      vi.advanceTimersByTime(1_000);
    } finally {
      vi.useRealTimers();
    }
    restart();
    expect(ceilingForCarryOn(chat)).toEqual(HELD);
  });

  it.each([null, 'not json', '{"asks":"sometimes"}'])(
    'one whose kept limit reads %s',
    async (kept) => {
      const chat = fresh();
      await ranUnder(chat);
      markRunningTurnOutsider(chat);
      db.update(sessionMetadata)
        .set({ lastTurnLimit: kept })
        .where(eq(sessionMetadata.sessionId, chat))
        .run();
      restart();
      expect(ceilingForCarryOn(chat)).toEqual(HELD);
    }
  );

  it('one in a chat a Telegram or Slack binding started, which stays its owner’s own', async () => {
    // Purpose: fails if carrying on after one inbox read makes a linked chat a stranger's for good,
    // or drops the limit its own turn had.
    const chat = fresh();
    await ranUnder(chat, EDITS);
    db.update(sessionMetadata)
      .set({ launchOrigin: 'relay-binding' })
      .where(eq(sessionMetadata.sessionId, chat))
      .run();
    markRunningTurnOutsider(chat);
    restart();
    const both = { ...HELD, permissionCeiling: ['runtime-default', EDITS] };
    expect(await carriedOn(chat)).toEqual(both);
    markRunningTurnOutsider(chat); // the carried-on turn reads too
    expect(ceilingForCarryOn(chat)).toEqual(both);
    expect(chatHeldStrangerWords(chat)).toBe(false);
    // Nor when the cut turn's own limit was saved with its start.
    restart();
    await ranWith(chat, { permissionCeiling: EDITS, ...MARKED });
    expect(lastTurnLevelOf(chat)).toMatchObject({ asks: 'always', outsider: true });
    expect(chatHeldStrangerWords(chat)).toBe(false);
  });
});

describe('a turn the agent opens itself after one that was carried on', () => {
  it.each<[string, TurnPermissionCeiling | undefined, object, object]>([
    ['the original turn’s power', undefined, { ...FULL, outsider: true }, MARKED],
    [
      'the original turn’s limit, never more',
      EDITS,
      { asks: 'when-risky', reach: 'edit', outsider: true },
      { permissionCeiling: EDITS, ...MARKED },
    ],
    ['a stranger’s hold', 'runtime-default', { asks: 'always', outsider: true }, HELD],
  ])('has %s, and so does the next restart', async (_name, ceiling, level, bound) => {
    // Purpose: fails if the turn that follows a carried-on one asks for more than the original did,
    // or does not keep its limit or its hold.
    const chat = fresh();
    await ranUnder(chat, ceiling);
    markRunningTurnOutsider(chat);
    restart();
    await carriedOn(chat);
    expect(await agentOpensTurn(chat)).toMatchObject(level);
    restart();
    expect(await carriedOn(chat)).toEqual(bound);
  });
});

it('a chat whose latest turn was not held keeps no limit and is carried on as it was', async () => {
  const chat = fresh();
  await ranUnder(chat, EDITS);
  restart();
  expect(limitOf(chat)).toBeNull();
  expect(ceilingForCarryOn(chat)).toEqual({ continues: true });
});

describe('two rows a rename joins', () => {
  const held = (lastTurnLimit: string | null) => ({
    lastTurnHeld: true,
    lastTurnLimit,
    bridgedSender: null,
  });
  const free = { lastTurnHeld: false, lastTurnLimit: null, bridgedSender: null };

  it('keep a limit only when no held row says another', () => {
    // Purpose: two different limits are no known limit, so the chat is held.
    const none = storedLimitOf(undefined);
    expect(mergedHolds(held(none), held(none)).lastTurnLimit).toBe(none);
    expect(mergedHolds(free, held(none)).lastTurnLimit).toBe(none);
    expect(
      mergedHolds(held(none), held(storedLimitOf('runtime-default'))).lastTurnLimit
    ).toBeNull();
    expect(mergedHolds(held(null), held(none)).lastTurnLimit).toBeNull();
  });
});

/**
 * A turn DorkOS starts on its own may wait behind other turns of its chat after its bound was
 * saved (`carry-on-ceiling.ts`). Through the whole registration seam (`decorateRuntime`): it starts
 * no stronger than the chat's latest turn, whichever ran last, and still reads as a turn that
 * carries its chat on.
 *
 * @vitest-environment node
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bothHold } from '@dorkos/shared/merged-holds';
import { createTestDb } from '@dorkos/test-utils/db';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import {
  parseQueuedLimits,
  queuedLimitsOf,
  serializeQueuedLimits,
} from '../../../session/message-dispatcher/carried-limits.js';
import { decorateRuntime } from '../../runtime-seam/decorate-runtime.js';
import { ceilingForCarryOn } from '../carry-on-ceiling.js';
import { setChatTurnRecordDb } from '../chat-row/chat-turn-record.js';
import { resetLiveOutsiderTurns } from '../live-outsider-turns.js';
import { resetMarkRecord, setTurnMarkedSink } from '../mark-record/mark-record.js';
import { chainOriginOf, lastTurnLevelOf, markRunningTurnOutsider } from '../turn-levels.js';
import { noteRoomChainOrigin, startTakesOutsideTextSwitch } from '../turn-start-marks.js';
import { TEAMMATE_LIMIT } from './teammate-turn.fixture.js';

const FULL = { asks: 'never', reach: 'everything' };
let counter = 0;
const fresh = () => `at-launch-${(counter += 1)}`;

/** Run one turn to its end through every decorator a registered runtime gets. */
async function ran(chat: string, opts?: MessageOpts): Promise<void> {
  const runtime = decorateRuntime(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    { storedPermissionModeOf: () => 'bypassPermissions' }
  );
  for await (const _event of runtime.sendMessage(chat, 'hi', { runId: randomUUID(), ...opts })) {
    // drain
  }
}

/** The chat's latest turn read outside words midway: held, with no limit of its own. */
async function readOutsideWords(chat: string): Promise<void> {
  await ran(chat);
  markRunningTurnOutsider(chat);
}

beforeEach(() => {
  setChatTurnRecordDb(createTestDb());
  resetLiveOutsiderTurns();
  resetMarkRecord();
});
afterEach(() => {
  setChatTurnRecordDb(undefined);
  setTurnMarkedSink(undefined);
  resetLiveOutsiderTurns();
  resetMarkRecord();
});

describe('a wake that waited behind another turn', () => {
  it.each<[string, (chat: string) => Promise<void>]>([
    ['held', readOutsideWords],
    ['not held', (chat) => ran(chat)],
  ])('is held when a held turn ran meanwhile, in a chat that was %s', async (_name, before) => {
    // Purpose: the wake follows the chat's latest turn, and so does the wake after it.
    const chat = fresh();
    await before(chat);
    const saved = ceilingForCarryOn(chat);
    expect(saved).not.toHaveProperty('permissionCeiling');
    await ran(chat, { permissionCeiling: 'runtime-default' });
    await ran(chat, saved);
    expect(lastTurnLevelOf(chat)).toMatchObject({ asks: 'always', reach: 'edit' });
    expect(ceilingForCarryOn(chat)).toMatchObject({
      permissionCeiling: 'runtime-default',
      continuationHold: true,
    });
  });

  it('keeps the limit of a teammate whose turn ran meanwhile', async () => {
    const chat = fresh();
    await ran(chat);
    const saved = ceilingForCarryOn(chat);
    await ran(chat, { permissionCeiling: TEAMMATE_LIMIT });
    await ran(chat, saved);
    expect(ceilingForCarryOn(chat)).toMatchObject({ permissionCeiling: TEAMMATE_LIMIT });
  });

  it('keeps the bound it was saved with when a freer turn ran meanwhile', async () => {
    const chat = fresh();
    await ran(chat, { permissionCeiling: 'runtime-default' });
    const saved = ceilingForCarryOn(chat);
    await ran(chat);
    await ran(chat, saved);
    expect(lastTurnLevelOf(chat)).toMatchObject({ asks: 'always', reach: 'edit' });
  });

  it('hands its own bound on when it reads outside words itself', async () => {
    // Purpose: fails if the wake after it takes the limit of the freer turn that ran before it.
    const chat = fresh();
    await ran(chat, { permissionCeiling: 'runtime-default' });
    const saved = ceilingForCarryOn(chat);
    await ran(chat);
    await ran(chat, saved);
    markRunningTurnOutsider(chat);
    expect(ceilingForCarryOn(chat)).toMatchObject({ permissionCeiling: 'runtime-default' });
  });

  it('runs as the turn before it did when nothing ran meanwhile', async () => {
    // Purpose: fails if reading the bound again makes an ordinary wake ask for more.
    const [free, read] = [fresh(), fresh()];
    await ran(free);
    await ran(free, ceilingForCarryOn(free));
    expect(lastTurnLevelOf(free)).toEqual(FULL);
    await readOutsideWords(read);
    await ran(read, ceilingForCarryOn(read));
    expect(lastTurnLevelOf(read)).toEqual({ ...FULL, outsider: true });
  });

  it('is still one when its message was kept on its row through a pause', () => {
    const kept = serializeQueuedLimits(queuedLimitsOf({ continues: true }));
    expect(parseQueuedLimits(kept, 'row')).toEqual({ continues: true });
  });
});

describe('a wake in a held chat reads as the turn it carries on', () => {
  it('stays in a stranger’s chain, and the Outside text switch does not cover it', async () => {
    const chat = fresh();
    await ran(chat, { turnStarter: 'telegram', carriedMarks: { outsider: true } });
    expect(chainOriginOf(chat)).toBe('stranger');
    await ran(chat, ceilingForCarryOn(chat));
    expect(chainOriginOf(chat)).toBe('stranger');
    expect(startTakesOutsideTextSwitch(chat)).toBe(false);
  });

  it('stays a stranger’s when the room that built it again says a stranger wrote its posts', async () => {
    // Purpose: a room turn built again still says whose posts it answers.
    const chat = fresh();
    noteRoomChainOrigin('room-turn-1', 'stranger');
    await ran(chat, {
      carriedMarks: { outsider: true },
      continues: true,
      roomTurn: { turnId: 'room-turn-1' } as MessageOpts['roomTurn'],
    });
    expect(chainOriginOf(chat)).toBe('stranger');
  });

  it('is not a plain start of its own', async () => {
    const chat = fresh();
    await readOutsideWords(chat);
    expect(startTakesOutsideTextSwitch(chat)).toBe(true);
    await ran(chat, ceilingForCarryOn(chat));
    expect(startTakesOutsideTextSwitch(chat)).toBe(false);
  });

  it('is recorded as having picked up a marked turn', async () => {
    const chat = fresh();
    await readOutsideWords(chat);
    const rows: unknown[] = [];
    setTurnMarkedSink((row) => {
      rows.push(row);
      return undefined;
    });
    await ran(chat, ceilingForCarryOn(chat));
    expect(JSON.stringify(rows)).toContain('"startKind":"restart"');
  });
});

describe('two bounds as one', () => {
  const hold = { permissionCeiling: 'runtime-default', continuationHold: true } as const;
  const strangers = { permissionCeiling: 'runtime-default' } as const;

  it('is a continuation’s hold only while every hold in it is one', () => {
    expect(bothHold(hold, hold)).toEqual(hold);
    expect(bothHold(hold, {})).toEqual(hold);
    expect(bothHold(strangers, hold)).toEqual(strangers);
    expect(bothHold(hold, strangers)).toEqual(strangers);
  });
});

/**
 * A chat whose background work ended with no turn after it is woken once
 * (`runs/effects/background-wake.ts`): when DorkOS itself ended the work
 * (the four-hour ceiling, a slot reclaim), and when work a finished turn held
 * went away with nothing waking the chat. Over the real run record, outbox
 * worker, computer face and launch path; only the runtime is a double.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, like, turnEffects, turnRuns } from '@dorkos/db';
import type { BackgroundEnding } from '@dorkos/shared/agent-runtime';
import { wakeChat } from '../index.js';
import {
  BACKGROUND_ENDED_WAKE_MESSAGE,
  BACKGROUND_MAY_REMAIN_WAKE_MESSAGE,
  HELD_WORK_GONE_WAKE_MESSAGE,
  backgroundEndedWake,
  heldWorkGoneWake,
  type BackgroundWakeDeps,
} from '../effects/background-wake.js';
import { backgroundEndingReport } from '../../session/turn-cutoff/background-ended.js';
import {
  resetBackgroundStopped,
  takeBackgroundStoppedForTurn,
} from '../../session/turn-cutoff/background-stopped.js';
import { wakeHarness, type WakeHarness } from './wake-harness.js';
import { ceilingCarrying } from '../../core/turn-power/turn-marks.js';
import { lastTurnLevelOf } from '../../core/turn-power/turn-levels.js';
import { ceilingForCarryOn } from '../../core/turn-power/carry-on-ceiling.js';
import { noteTurnHold, setContinuationHoldDb } from '../../core/turn-power/continuation-hold.js';

const EPOCH = '01BOOTEPOCHBGWAKE000000000';
const AT = Date.UTC(2026, 11, 9, 9, 0, 0);

let h: WakeHarness;

/** The real doors: the run record's wake, and the chat's latest run as the record keeps it. */
function deps(over: Partial<BackgroundWakeDeps> = {}): BackgroundWakeDeps {
  return {
    wake: wakeChat,
    canonicalId: async (id) => id,
    latestRun: (id) => h.record().store.listForChat(id).at(-1),
    cwdOf: () => h.home,
    ceilingOf: ceilingForCarryOn,
    ...over,
  };
}

const ending = (over: Partial<BackgroundEnding> = {}): BackgroundEnding => ({
  sessionId: h.sessionId,
  reason: 'ceiling',
  jobs: 1,
  outcome: 'ended',
  at: AT,
  ...over,
});

/** Every background wake's run, read straight from the table. */
const backgroundRuns = () =>
  h.db.select().from(turnRuns).where(like(turnRuns.startKey, 'wake:background:%')).all();

/** Every background wake saved, read straight from the outbox. */
const backgroundWakes = () =>
  h.db.select().from(turnEffects).where(like(turnEffects.key, 'wake:background:%')).all();

async function drain(times = 4): Promise<void> {
  for (let i = 0; i < times; i++) await h.pass();
}

beforeEach(() => {
  h = wakeHarness({ epoch: EPOCH });
  resetBackgroundStopped();
});

afterEach(async () => {
  setContinuationHoldDb(undefined);
  await h.dispose();
});

describe('a chat whose background work DorkOS ended wakes once', () => {
  it('a ceiling ending wakes the chat, and its turn takes the "stopped" note', async () => {
    // Purpose: fails if the ending still only leaves a note that nothing ever reads.
    await backgroundEndingReport(undefined, backgroundEndedWake(deps()))(ending());
    await vi.waitFor(() => expect(backgroundWakes()).toHaveLength(1));
    await drain();
    expect(h.answered).toEqual([BACKGROUND_ENDED_WAKE_MESSAGE]);
    expect(backgroundRuns()).toMatchObject([
      { startKey: `wake:background:ended:${h.sessionId}:ceiling:${AT}`, ending: 'completed' },
    ]);
    // The woken turn took the note the ending owed it.
    expect(takeBackgroundStoppedForTurn([], h.sessionId)).toBeNull();
  });

  it('never says the work stopped when some of it may still run', async () => {
    expect(await backgroundEndedWake(deps())(ending({ outcome: 'may-remain' }))).toBe(true);
    await drain();
    expect(h.answered).toEqual([BACKGROUND_MAY_REMAIN_WAKE_MESSAGE]);
    expect(BACKGROUND_MAY_REMAIN_WAKE_MESSAGE).not.toMatch(/stopped/);
  });

  it('wakes only a chat that is still stored, in its own folder', async () => {
    // Purpose: fails if a wake for a deleted chat could start a new one.
    await backgroundEndedWake(deps({ cwdOf: () => h.home }))(ending());
    const [effect] = backgroundWakes();
    expect(JSON.parse(effect!.payloadJson)).toMatchObject({
      start: { cwd: h.home },
      onlyIfChatExists: { cwd: h.home },
    });
  });

  it('wakes the chat by its canonical id, once, however often one ending is told', async () => {
    const onEnded = backgroundEndedWake(deps({ canonicalId: async () => h.sessionId }));
    await onEnded(ending({ sessionId: 'first-turn-key', outcome: 'pending' }));
    expect(await onEnded(ending({ sessionId: 'first-turn-key' }))).toBe(true);
    expect(await onEnded(ending({ sessionId: 'first-turn-key', outcome: 'may-remain' }))).toBe(
      false
    );
    await drain();
    expect(h.answered).toEqual([BACKGROUND_ENDED_WAKE_MESSAGE]);
    expect(backgroundRuns()).toHaveLength(1);
  });

  it.each([
    ['a pause, which meant to stop the agent', { reason: 'pause' }],
    ['a credits unlink', { reason: 'credits' }],
    ['a slot reclaim, whose woken turn would only reclaim the next slot', { reason: 'reclaim' }],
    ['an ending not yet settled', { outcome: 'pending' }],
    ['an ending that took no jobs', { jobs: 0 }],
  ] as const)('wakes nobody for %s', async (_name, over) => {
    await expect(backgroundEndedWake(deps())(ending(over))).resolves.toBe(false);
    expect(backgroundWakes()).toEqual([]);
  });

  it('never loops: work a wake’s own turn set going ends with no second wake', async () => {
    // Purpose: fails if a shell that never ends is woken every four hours for ever.
    const onEnded = backgroundEndedWake(deps());
    expect(await onEnded(ending())).toBe(true);
    await drain();
    expect(h.answered).toEqual([BACKGROUND_ENDED_WAKE_MESSAGE]);
    // The woken turn started the shell again, and it hit the ceiling too.
    expect(await onEnded(ending({ at: AT + 4 * 60 * 60_000 }))).toBe(false);
    expect(backgroundWakes()).toHaveLength(1);
    // Somebody else's turn runs: work it starts is new, and its ending wakes again.
    wakeChat({
      sourceKind: 'signin',
      eventId: 'flow-1',
      start: {
        sessionId: h.sessionId,
        content: 'Signed in.',
        origin: { kind: 'resume' },
        tier: 'owner',
      },
    });
    await drain();
    expect(await onEnded(ending({ at: AT + 8 * 60 * 60_000 }))).toBe(true);
    await drain();
    expect(backgroundRuns()).toHaveLength(2);
  });

  it.each([
    ['a room', { kind: 'room', externalAuthor: false }],
    ['a schedule', { kind: 'schedule' }],
    ['a heartbeat', { kind: 'heartbeat' }],
  ] as const)('leaves a chat %s drives to it', async (_name, origin) => {
    const wake = vi.fn(() => true);
    const onEnded = backgroundEndedWake(
      deps({ wake, latestRun: () => ({ startKey: null, origin }) })
    );
    await expect(onEnded(ending())).resolves.toBe(false);
    expect(wake).not.toHaveBeenCalled();
  });
});

describe('a woken turn runs no stronger than the chat’s latest turn', () => {
  it('carries a teammate’s limit into the turn it wakes', async () => {
    // Purpose (Security): fails if a chat a teammate's room turn reached is woken at the owner's level.
    const teammate = [{ roomId: 'room-ops', authorId: 'author-priya' }];
    wakeChat({
      sourceKind: 'signin',
      eventId: 'teammate-turn',
      start: {
        sessionId: h.sessionId,
        content: 'Priya asked for the build.',
        origin: { kind: 'resume' },
        tier: 'owner',
        permissionCeiling: ceilingCarrying({ teammate }),
      },
    });
    await drain();
    expect(lastTurnLevelOf(h.sessionId)?.teammate).toEqual(teammate);
    expect(await backgroundEndedWake(deps())(ending())).toBe(true);
    await drain();
    expect(h.answered.at(-1)).toBe(BACKGROUND_ENDED_WAKE_MESSAGE);
    // The woken turn ran under the same teammate's limit, not the owner's full level.
    expect(lastTurnLevelOf(h.sessionId)?.teammate).toEqual(teammate);
  });

  it('keeps both the chat’s mark and the teammate’s limit when both apply', async () => {
    const teammate = [{ roomId: 'room-ops', authorId: 'author-priya' }];
    setContinuationHoldDb(h.db);
    expect(ceilingForCarryOn(h.sessionId)).toEqual({ continues: true });
    wakeChat({
      sourceKind: 'signin',
      eventId: 'teammate-held',
      start: {
        sessionId: h.sessionId,
        content: 'Priya asked again.',
        origin: { kind: 'resume' },
        tier: 'owner',
        permissionCeiling: ceilingCarrying({ teammate }),
      },
    });
    await drain();
    noteTurnHold(h.sessionId, true);
    expect(ceilingForCarryOn(h.sessionId)).toEqual({
      permissionCeiling: ceilingCarrying({ teammate }),
      carriedMarks: { outsider: true },
      continues: true,
    });
  });
});

describe('work a finished turn held went away with nothing waking the chat', () => {
  it('wakes the chat once, under the time the watch began', async () => {
    const wakeHeld = heldWorkGoneWake(deps());
    expect(await wakeHeld(h.sessionId, AT)).toBe(true);
    expect(await wakeHeld(h.sessionId, AT)).toBe(false);
    await drain();
    expect(h.answered).toEqual([HELD_WORK_GONE_WAKE_MESSAGE]);
    expect(
      h.db
        .select()
        .from(turnRuns)
        .where(eq(turnRuns.startKey, `wake:background:held:${h.sessionId}:${AT}`))
        .all()
    ).toHaveLength(1);
  });

  it('wakes nobody when the chat’s latest turn was a background wake’s own', async () => {
    expect(await backgroundEndedWake(deps())(ending())).toBe(true);
    await drain();
    await expect(heldWorkGoneWake(deps())(h.sessionId, AT + 1)).resolves.toBe(false);
    expect(backgroundWakes()).toHaveLength(1);
  });
});

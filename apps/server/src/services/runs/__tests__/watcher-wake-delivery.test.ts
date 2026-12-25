/**
 * A watcher's wake delivered (spec `one-wake-and-watchers` §5.3; O7b): the
 * `wake_chat` handler's watcher branch over the real space face, outbox
 * worker, computer face, launch path, dispatcher and SQLite. Only the runtime
 * is a double and the clock is injected. Covers P1 and P2 (one run across a
 * kill and a repeat), P5 and P6 (marked from acceptance, fenced words), P11
 * (a paused agent), P13 and P34 (a chat not here), P28 (a room's chat, and a
 * launch origin that may not be woken), P38 (a scheduled run's chat and an
 * agent's direct chat, woken unattended, counted against the turn limit and
 * held to the schedule's own mode) and the order of one registration's fires.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { eq, pulseRuns, pulseSchedules, turnEffects, turnRuns, wakeFires } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { MessageOpts, TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import { READ_ONLY_LEVEL, resolveCeilingLevel } from '@dorkos/shared/permission-semantics';
import { runtimeRegistry } from '../../core/runtime-registry.js';
import { scheduleCeilingOfChat } from '../../tasks/session/schedule-chat-ceiling.js';
import { ownLevelBounds } from '@dorkos/shared/turn-rules';
import { isFullLevel } from '../../core/turn-power/full-autonomy.js';
import { EFFECT_LEASE_MS } from '../effects/worker.js';
import { wakeChatHandler } from '../effects/handlers/wake-chat.js';
import { TurnStartRefusedError } from '../turn-port.js';
import { wakeHarness, type WakeHarness } from './wake-harness.js';

const EPOCH = '01BOOTEPOCHWATCHERWAKE0000';
const NEXT_EPOCH = '01BOOTEPOCHWATCHERWAKE0001';
const APP = 'pr-watcher-demo';

let h: WakeHarness;

afterEach(async () => {
  await h.dispose();
});

/** A harness whose chat a watcher may wake, unless a case says otherwise. */
function boot(over: Parameters<typeof wakeHarness>[0] = { epoch: EPOCH }): WakeHarness {
  return wakeHarness({
    launchOrigin: 'interactive',
    computer: { registry: runtimeRegistry },
    ...over,
  });
}

/** One registration on `sessionId` (the harness's chat by default). */
const register = (sessionId = h.sessionId) =>
  h.record().wakes.create({ sessionId, extensionId: APP, label: 'PR #123 in acme/site' });

/** Fire one event for a registration. */
async function fire(registrationId: string, eventId = 'pr-123:merged') {
  const answer = await h.record().wakes.fire({
    registrationId,
    extensionId: APP,
    appName: 'PR Watcher',
    eventId,
    text: `PR #123 in acme/site: ${eventId}.`,
  });
  return h.record().wakes.fireById(answer.fireId)!;
}

/** Every run made under one fire's key, read straight from the table. */
const runsOf = (registrationId: string, eventId = 'pr-123:merged') =>
  h.db
    .select()
    .from(turnRuns)
    .where(eq(turnRuns.startKey, `wake:watcher:${registrationId}/${eventId}`))
    .all();

/** The fire's `wake_chat` effect, read straight from the table. */
const effectOf = (registrationId: string, eventId = 'pr-123:merged') =>
  h.db
    .select()
    .from(turnEffects)
    .where(eq(turnEffects.key, `wake:watcher:${registrationId}/${eventId}`))
    .get();

async function drain(times = 4): Promise<void> {
  for (let i = 0; i < times; i++) await h.pass();
}

describe('a watcher’s wake makes one marked turn (§5.3)', () => {
  it('runs the fire’s fenced words byte for byte, marked from acceptance (P5, P6)', async () => {
    h = boot();
    const reg = register();
    const saved = await fire(reg.id);
    await drain();

    expect(h.answered).toEqual([saved.content]);
    // The runtime is told the words are not the owner's (`wordsFromOrigin`).
    expect(h.runtime.sendMessage.mock.calls[0]![2]).toMatchObject({ wordsFrom: 'outside' });
    const [run] = runsOf(reg.id);
    expect(run).toMatchObject({
      sourceRef: `wake-fire:${saved.id}`,
      // Its words wait in the composer, as a mini app's message does (§5.4).
      queueMessageId: expect.any(String),
      ending: 'completed',
    });
    expect(JSON.parse(run!.originJson!)).toEqual({ kind: 'watcher-wake' });
    expect(JSON.parse(run!.marks!)).toEqual({ outsider: true });
    expect(h.record().wakes.fireById(saved.id)).toMatchObject({ runId: run!.id, outcome: null });
    expect(effectOf(reg.id)?.state).toBe('done');
  });

  it('answers a later fire of the same event as a repeat that runs nothing (P2, P7)', async () => {
    h = boot();
    const reg = register();
    const saved = await fire(reg.id);
    await drain();
    await expect(
      h.record().wakes.fire({
        registrationId: reg.id,
        extensionId: APP,
        appName: 'PR Watcher',
        eventId: 'pr-123:merged',
        text: 'again',
      })
    ).resolves.toEqual({ status: 'repeat', fireId: saved.id });
    await drain();
    expect(h.answered).toHaveLength(1);
    expect(runsOf(reg.id)).toHaveLength(1);
  });

  it.each([
    ['after the fire is saved, before the worker takes it', async () => {}],
    [
      'after the worker took the wake, before its run was made',
      async () => {
        expect(h.record().effects.leaseNext(EPOCH, EFFECT_LEASE_MS)?.kind).toBe('wake_chat');
      },
    ],
  ])('loses nothing and doubles nothing across a kill %s (P1)', async (_point, killHere) => {
    h = boot();
    const reg = register();
    const saved = await fire(reg.id);
    await killHere();
    h.kill();
    h.boot(NEXT_EPOCH);
    await drain();
    expect(h.answered).toEqual([saved.content]);
    expect(runsOf(reg.id)).toHaveLength(1);
  });

  it('delivers one registration’s fires in the order they were saved', async () => {
    h = boot();
    const reg = register();
    const first = await fire(reg.id, 'event-1');
    const second = await fire(reg.id, 'event-2');
    // The later fire is handled first: it waits while the earlier one has no run.
    const later = h.record().effects.get(effectOf(reg.id, 'event-2')!.id)!;
    const handler = wakeChatHandler({
      runs: h.record().store,
      effects: h.record().effects,
      port: h.record().port,
      wakes: h.record().wakes,
    });
    const ctx = { now: h.now, markDone: vi.fn(), release: vi.fn() };
    expect(await handler.handle(later, ctx)).toMatchObject({ kind: 'wait' });
    expect(runsOf(reg.id, 'event-2')).toEqual([]);

    await drain(8);
    expect(h.answered).toEqual([first.content, second.content]);
  });

  it('lets a later fire go once an earlier one expired or failed for good with no run (§5.3 step 2)', async () => {
    h = boot();
    const reg = h.record().wakes.create({
      sessionId: h.sessionId,
      extensionId: APP,
      label: 'PR #123 in acme/site',
      notAfter: h.now() + 20 * 24 * 60 * 60_000,
    });
    const lost = await fire(reg.id, 'event-1');
    h.advance(6 * 24 * 60 * 60_000);
    const failed = await fire(reg.id, 'event-2');
    const kept = await fire(reg.id, 'event-3');
    // The first fire's wake passes its seven days unhandled; the second is dropped for good.
    h.advance(1.5 * 24 * 60 * 60_000);
    const handler = wakeChatHandler({
      runs: h.record().store,
      effects: h.record().effects,
      port: h.record().port,
      wakes: h.record().wakes,
    });
    handler.onEnded!(h.record().effects.get(effectOf(reg.id, 'event-2')!.id)!);
    for (let i = 0; i < 4 && h.answered.length === 0; i++) {
      h.advance(2_000);
      await drain();
    }

    expect(h.record().wakes.fireById(lost.id)).toMatchObject({ runId: null, outcome: 'expired' });
    expect(h.record().wakes.fireById(failed.id)).toMatchObject({ runId: null, outcome: 'dropped' });
    expect(h.answered).toEqual([kept.content]);
  });

  it.each(['interactive', 'schedule'])(
    'waits while the agent is paused and runs once the pause lifts, in an %s chat (P11)',
    async (launchOrigin) => {
      let paused = true;
      h = boot({
        epoch: EPOCH,
        launchOrigin,
        record: {
          admission: {
            admission: {
              pausedAgent: () => (paused ? { name: 'Demo agent' } : undefined),
              machineFull: () => false,
            },
          },
        },
      });
      const reg = register();
      const saved = await fire(reg.id);
      await drain();
      expect(h.answered).toEqual([]);
      expect(runsOf(reg.id)[0]).toMatchObject({ status: 'queued', waitReason: 'paused' });

      paused = false;
      for (let i = 0; i < 3 && h.answered.length === 0; i++) {
        h.advance(10 * 60_000);
        await drain();
      }
      expect(h.answered).toEqual([saved.content]);
    }
  );
});

describe('a chat a watcher may not wake (§4.6, §5.3)', () => {
  it('drops a fire for a room’s chat on the space side and ends its watch (P28)', async () => {
    h = boot({
      epoch: EPOCH,
      record: {
        handlers: { roomForSession: (id) => (id === h.sessionId ? 'room-demo' : undefined) },
      },
    });
    const reg = register();
    const saved = await fire(reg.id);
    await drain();

    expect(runsOf(reg.id)).toEqual([]);
    expect(h.record().wakes.fireById(saved.id)).toMatchObject({ runId: null, outcome: 'dropped' });
    expect(h.record().wakes.get(reg.id)).toMatchObject({ state: 'ended', endedBy: 'chat_gone' });
    expect(effectOf(reg.id)?.state).toBe('done');
  });

  it.each([
    ['a chat no runtime holds', 'chat_not_found', 'chat-gone-demo', 'interactive'],
    ['a beat’s chat', 'chat_not_reachable', undefined, 'heartbeat'],
  ])(
    'lets the computer refuse %s and ends the watch from the run (P13, P28, P34)',
    async (_name, reason, chat, launchOrigin) => {
      h = boot({ epoch: EPOCH, launchOrigin, computer: { registry: runtimeRegistry } });
      const reg = register(chat ?? h.sessionId);
      const saved = await fire(reg.id);
      await drain();

      expect(h.answered).toEqual([]);
      const [run] = runsOf(reg.id);
      expect(run).toMatchObject({ status: 'cancelled' });
      expect(JSON.parse(run!.endingDetail ?? '{}')).toMatchObject({ cancelledBecause: reason });
      expect(h.record().wakes.fireById(saved.id)?.runId).toBe(run!.id);
      await vi.waitFor(() =>
        expect(h.record().wakes.get(reg.id)).toMatchObject({ state: 'ended', endedBy: 'chat_gone' })
      );
    }
  );

  it.each([
    ['a scheduled run’s chat', 'schedule'],
    ['an agent’s direct chat', 'agent-dm'],
  ])(
    'wakes %s with nobody attending, no looser than the runtime default (P38, O14)',
    async (_name, launchOrigin) => {
      h = boot({ epoch: EPOCH, launchOrigin, computer: { registry: runtimeRegistry } });
      const reg = register();
      const saved = await fire(reg.id);
      await drain();

      // It runs, marked and fenced like every wake.
      expect(h.answered).toEqual([saved.content]);
      const [run] = runsOf(reg.id);
      expect(JSON.parse(run!.marks!)).toEqual({ outsider: true });
      // Nobody attends it: a held action answers at once and waits for a person.
      const opts = h.runtime.sendMessage.mock.calls.at(-1)?.[2] as MessageOpts;
      expect(opts).toMatchObject({ unattendedApprovals: true });
      // The ask stop survives what a chat set to Full sets aside (DOR-3394), so even a chat
      // set to Full reads as not Full for the wake, and nothing is approved by a mode.
      const own = ownLevelBounds(opts.permissionCeiling);
      expect(own).toEqual({ asks: 'always', reach: 'edit' });
      expect(isFullLevel(own as TurnPermissionLevel)).toBe(false);
      // It is no person's, so it counts against the agent's turn limit like any wake.
      expect(h.launches.map((launch) => launch.countsTowardLaunchCap)).toEqual([true]);
    }
  );

  it('wakes a person’s own chat as before, attended (O14 adds nothing there)', async () => {
    h = boot();
    const reg = register();
    await fire(reg.id);
    await drain();

    const opts = h.runtime.sendMessage.mock.calls.at(-1)?.[2] as MessageOpts;
    expect(opts.unattendedApprovals).not.toBe(true);
    expect(ownLevelBounds(opts.permissionCeiling)).toBeUndefined();
  });

  it('drops a fire the space face refuses, and never retries it (§5.3 step 5)', async () => {
    h = boot();
    const reg = register();
    const saved = await fire(reg.id);
    const effect = h.record().effects.leaseNext(EPOCH, EFFECT_LEASE_MS)!;
    const start = vi.fn(() => {
      throw new TurnStartRefusedError('invalid_agent_path', 'No agent answers there.');
    });
    const handler = wakeChatHandler({
      runs: h.record().store,
      effects: h.record().effects,
      port: { start },
      wakes: h.record().wakes,
    });
    const ctx = { now: h.now, markDone: vi.fn(), release: vi.fn() };
    expect(await handler.handle(effect, ctx)).toEqual({ kind: 'done' });
    expect(ctx.markDone).toHaveBeenCalledWith({ dropped: 'invalid_agent_path' });
    expect(h.db.select().from(wakeFires).where(eq(wakeFires.id, saved.id)).get()?.outcome).toBe(
      'dropped'
    );
    expect(h.record().wakes.get(reg.id)?.state).toBe('active');
  });
});

describe('a scheduled run’s chat keeps its schedule’s mode (§4.6, O14)', () => {
  const ASK_STOP = { asks: 'always', reach: 'edit' };

  /** A schedule at `mode` that ran once in `sessionId`. */
  function scheduleRanIn(db: ReturnType<typeof createTestDb>, sessionId: string, mode: string) {
    const id = `sched-${mode}`;
    const at = '2026-12-01T09:00:00.000Z';
    db.insert(pulseSchedules)
      .values({
        id,
        name: id,
        cron: '0 9 * * *',
        prompt: 'Check the demo inbox.',
        status: 'active',
        filePath: `/demo/${id}/SKILL.md`,
        permissionMode: mode,
        createdAt: at,
        updatedAt: at,
      })
      .run();
    db.insert(pulseRuns)
      .values({
        id: `run-${mode}`,
        scheduleId: id,
        status: 'completed',
        startedAt: at,
        trigger: 'scheduled',
        createdAt: at,
        sessionId,
      })
      .run();
    return id;
  }

  /** Boot over `db` with the tasks domain's read handed in, as startup does. */
  const bootScheduled = (db: ReturnType<typeof createTestDb>) =>
    boot({
      db,
      epoch: EPOCH,
      launchOrigin: 'schedule',
      record: {
        handlers: { scheduleCeilingOf: (id) => scheduleCeilingOfChat(db, id, runtimeRegistry) },
      },
    });

  /** The level the runtime was handed for the wake's turn, its own bounds resolved. */
  async function wakeLevel(): Promise<{ own: unknown; level: TurnPermissionLevel }> {
    const reg = register();
    await fire(reg.id);
    await drain();
    const opts = h.runtime.sendMessage.mock.calls.at(-1)?.[2] as MessageOpts;
    const own = ownLevelBounds(opts.permissionCeiling);
    const declared = h.runtime.getCapabilities().permissionModes;
    return { own, level: resolveCeilingLevel(declared, own!) };
  }

  it('holds a Plan schedule’s chat to read only, beside the ask stop', async () => {
    const db = createTestDb();
    h = bootScheduled(db);
    scheduleRanIn(db, h.sessionId, 'plan');
    const { own, level } = await wakeLevel();
    expect(own).toEqual([READ_ONLY_LEVEL, ASK_STOP]);
    expect(level).toEqual(READ_ONLY_LEVEL);
  });

  it.each([
    ['the stricter first', ['plan', 'acceptEdits']],
    ['the stricter last', ['acceptEdits', 'plan']],
  ])('takes the strictest of two schedules that ran in the chat (%s)', async (_order, modes) => {
    const db = createTestDb();
    h = bootScheduled(db);
    for (const mode of modes) scheduleRanIn(db, h.sessionId, mode);
    expect((await wakeLevel()).level).toEqual(READ_ONLY_LEVEL);
  });

  it('holds the chat to read only once its schedule is deleted: it fails closed', async () => {
    // Fails if a deleted Plan schedule's chat falls back to the ask stop alone.
    const db = createTestDb();
    h = bootScheduled(db);
    const id = scheduleRanIn(db, h.sessionId, 'plan');
    db.delete(pulseSchedules).where(eq(pulseSchedules.id, id)).run();
    const { own, level } = await wakeLevel();
    expect(own).toEqual([READ_ONLY_LEVEL, ASK_STOP]);
    expect(level).toEqual(READ_ONLY_LEVEL);
  });
});

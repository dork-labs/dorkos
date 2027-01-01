/**
 * A watch's end, told to its chat (spec `one-wake-and-watchers` §4.2, §4.5,
 * §5.4, §5.6, §6.5; O7c): the deadline that ends a watch while DorkOS runs and
 * across restarts (P8), the one ended notice each telling end writes, a fire
 * racing a cancel (P35), and a watcher's wake that expires before its run,
 * which tells the person once. Over the real space face, outbox worker,
 * computer face, launch path, dispatcher, notification pipeline and SQLite.
 * Only the runtime is a double and the clock is injected.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { and, eq, notifications, turnEffects, turnRuns, wakeFires } from '@dorkos/db';
import { NotificationStore } from '../../notifications/notification-store.js';
import {
  NotificationService,
  setNotificationService,
} from '../../notifications/notification-service.js';
import { runtimeRegistry } from '../../core/runtime-registry.js';
import { WakeStoreError } from '../wakes/wake-store.js';
import { wakeHarness, type WakeHarness } from './wake-harness.js';

const EPOCHS = [
  '01BOOTEPOCHWAKEENDED000000',
  '01BOOTEPOCHWAKEENDED000001',
  '01BOOTEPOCHWAKEENDED000002',
];
const APP = 'pr-watcher-demo';
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

let h: WakeHarness;

afterEach(async () => {
  await h.dispose();
  setNotificationService(null);
});

/** A harness whose chat a watcher may wake, with the person's inbox on its database. */
function boot(staysOn?: () => { computerName?: string } | undefined): WakeHarness {
  const harness = wakeHarness({
    epoch: EPOCHS[0]!,
    launchOrigin: 'interactive',
    computer: { registry: runtimeRegistry },
    record: { handlers: { staysOn, appNameOf: (id) => (id === APP ? 'PR Watcher' : undefined) } },
  });
  setNotificationService(new NotificationService(new NotificationStore(harness.db)));
  return harness;
}

/** One registration on the harness's chat. */
const register = (notAfter?: number) =>
  h.record().wakes.create({
    sessionId: h.sessionId,
    extensionId: APP,
    label: 'PR #123 in acme/site',
    ...(notAfter !== undefined ? { notAfter } : {}),
  });

/** Fire one event for a registration. */
const fire = (registrationId: string, eventId = 'pr-123:merged') =>
  h.record().wakes.fire({
    registrationId,
    extensionId: APP,
    appName: 'PR Watcher',
    eventId,
    text: `PR #123 in acme/site: ${eventId}.`,
  });

/** A registration's fires for one event id, read straight from the table. */
const firesOf = (registrationId: string, eventId: string) =>
  h.db
    .select()
    .from(wakeFires)
    .where(and(eq(wakeFires.registrationId, registrationId), eq(wakeFires.eventId, eventId)))
    .all();

/** Every run its ended notice made. */
const noticeRuns = (registrationId: string) =>
  h.db
    .select()
    .from(turnRuns)
    .where(eq(turnRuns.startKey, `wake:watcher:${registrationId}/dorkos.ended`))
    .all();

async function drain(times = 4): Promise<void> {
  for (let i = 0; i < times; i++) await h.pass();
}

/** The one ended notice's words the agent read, checked fenced and marked. */
function expectOneNotice(registrationId: string, line: string): void {
  const [notice] = firesOf(registrationId, 'dorkos.ended');
  expect(firesOf(registrationId, 'dorkos.ended')).toHaveLength(1);
  expect(h.answered.filter((words) => words.includes('Event: dorkos.ended'))).toEqual([
    notice!.content,
  ]);
  const begin = notice!.content.indexOf(`--- BEGIN UNTRUSTED WATCHER WAKE ${notice!.fenceNonce}`);
  expect(begin).toBeGreaterThan(0);
  // The app's name and its label are inside the fence; the line outside names no app.
  expect(notice!.content.slice(begin)).toContain('From the PR Watcher app');
  expect(notice!.content.slice(begin)).toContain('Watching: PR #123 in acme/site');
  expect(notice!.content.slice(begin)).toContain(line);
  expect(notice!.content.slice(0, begin)).not.toContain('PR Watcher');
  const [run] = noticeRuns(registrationId);
  expect(noticeRuns(registrationId)).toHaveLength(1);
  expect(JSON.parse(run!.originJson!)).toEqual({ kind: 'watcher-wake' });
  expect(JSON.parse(run!.marks!)).toEqual({ outsider: true });
}

const DEADLINE_LINE = 'This watch reached its time limit and ended.';

describe('a watch reaches its deadline (§4.2 move 3, P8)', () => {
  it('while DorkOS runs: expires once and its chat gets one ended notice', async () => {
    h = boot();
    const reg = register(h.now() + HOUR);
    await drain();
    expect(h.record().wakes.get(reg.id)?.state).toBe('active');

    h.advance(HOUR + 1);
    await drain(6);
    expect(h.record().wakes.get(reg.id)).toMatchObject({ state: 'expired', endedBy: 'deadline' });
    expectOneNotice(reg.id, DEADLINE_LINE);

    h.advance(DAY);
    await drain();
    expectOneNotice(reg.id, DEADLINE_LINE);
    // The deadline itself starts no turn: only its notice made a run.
    expect(
      h.db
        .select()
        .from(turnRuns)
        .all()
        .map((run) => run.startKey)
    ).toEqual([`wake:watcher:${reg.id}/dorkos.ended`]);
  });

  it('never ends a newer watch of the same chat and app: it is keyed by its registration', async () => {
    h = boot();
    const old = register(h.now() + HOUR);
    h.record().wakes.end(old.id, 'cancelled', 'agent');
    const renewed = register(h.now() + 10 * DAY);
    h.advance(2 * HOUR);
    await drain(6);
    expect(h.record().wakes.get(renewed.id)?.state).toBe('active');
    expect(firesOf(renewed.id, 'dorkos.ended')).toEqual([]);
    expect(h.answered).toEqual([]);
  });

  it('while DorkOS is down: handled at boot, once, also across a second restart', async () => {
    h = boot();
    const reg = register(h.now() + HOUR);
    h.kill();
    h.advance(2 * HOUR);
    h.boot(EPOCHS[1]!);
    await drain(6);
    expect(h.record().wakes.get(reg.id)).toMatchObject({ state: 'expired', endedBy: 'deadline' });
    expectOneNotice(reg.id, DEADLINE_LINE);

    h.kill();
    h.boot(EPOCHS[2]!);
    await drain(6);
    expectOneNotice(reg.id, DEADLINE_LINE);
  });

  it('down past the deadline’s own week: still expires once, told once', async () => {
    h = boot();
    const reg = register(h.now() + HOUR);
    h.kill();
    h.advance(HOUR + 8 * DAY);
    h.boot(EPOCHS[1]!);
    await drain(6);
    expect(h.record().wakes.get(reg.id)).toMatchObject({ state: 'expired', endedBy: 'deadline' });
    expectOneNotice(reg.id, DEADLINE_LINE);
  });

  it('leaves a watch that already ended alone', async () => {
    h = boot();
    const reg = register(h.now() + HOUR);
    h.record().wakes.end(reg.id, 'cancelled', 'agent');
    h.advance(2 * HOUR);
    await drain(6);
    expect(h.record().wakes.get(reg.id)).toMatchObject({ state: 'cancelled', endedBy: 'agent' });
    expect(firesOf(reg.id, 'dorkos.ended')).toEqual([]);
    expect(h.answered).toEqual([]);
  });
});

describe('who an end tells (§4.5, §6.5)', () => {
  it.each([
    ['a person cancels it', 'cancelled', 'person', 'A person stopped this watch.'],
    ['the app cancels it', 'cancelled', 'app', 'The app stopped this watch.'],
    ['the app is removed', 'ended', 'app_removed', 'The app was removed, so this watch ended.'],
  ] as const)('tells the chat once when %s', async (_when, to, by, line) => {
    h = boot();
    const reg = register();
    h.record().wakes.end(reg.id, to, by);
    await drain(6);
    expectOneNotice(reg.id, line);
  });

  it.each([
    ['the asking agent cancels it', 'cancelled', 'agent'],
    ['its chat is gone', 'ended', 'chat_gone'],
  ] as const)('tells nobody when %s', async (_when, to, by) => {
    h = boot();
    const reg = register();
    h.record().wakes.end(reg.id, to, by);
    await drain(6);
    expect(firesOf(reg.id, 'dorkos.ended')).toEqual([]);
    expect(h.answered).toEqual([]);
  });
});

describe('a fire and a cancel of one watch at once (§5.7, P35)', () => {
  it.each(Array.from({ length: 5 }, (_, i) => i))(
    'fire first: the wake runs, then the ended notice (round %i)',
    async () => {
      h = boot();
      const reg = register();
      const saved = await fire(reg.id);
      h.record().wakes.end(reg.id, 'cancelled', 'person');
      await drain(8);
      const fired = h.record().wakes.fireById(saved.fireId)!;
      const [notice] = firesOf(reg.id, 'dorkos.ended');
      expect(h.answered).toEqual([fired.content, notice!.content]);
    }
  );

  it.each(Array.from({ length: 5 }, (_, i) => i))(
    'cancel first: ended, nothing saved, no wake (round %i)',
    async () => {
      h = boot();
      const reg = register();
      // The fire waits on the chat's lock; the cancel's transaction commits first.
      const racing = fire(reg.id);
      h.record().wakes.end(reg.id, 'cancelled', 'person');
      const refused = await racing.then(
        () => undefined,
        (err: unknown) => (err instanceof WakeStoreError ? err.code : err)
      );
      expect(refused).toBe('ended');
      expect(firesOf(reg.id, 'pr-123:merged')).toEqual([]);
      await drain(6);
      expect(h.answered.filter((words) => words.includes('pr-123:merged'))).toEqual([]);
      expectOneNotice(reg.id, 'A person stopped this watch.');
    }
  );
});

describe('the wake_chat handler sorts a wake by its source', () => {
  /** Save a `wake_chat` straight into the outbox, as an older build or a stranger would. */
  const saveRaw = (key: string, payload: unknown) =>
    h.record().effects.insert({
      kind: 'wake_chat',
      key,
      sessionId: h.sessionId,
      payload,
      delivery: 'repeatable',
      notAfter: h.now() + DAY,
    });

  it('runs a wake saved before watchers, with no source, the way it always ran', async () => {
    h = boot();
    const words = 'The sign-in finished. Pick the job back up.';
    saveRaw('wake:signin:before-upgrade', {
      sourceKind: 'signin',
      eventId: 'before-upgrade',
      start: {
        sessionId: h.sessionId,
        cwd: h.home,
        content: words,
        origin: { kind: 'resume' },
        tier: 'owner',
      },
    });
    await drain();
    expect(h.answered).toEqual([words]);
  });

  it('refuses a source this build does not know, and starts nothing', async () => {
    h = boot();
    saveRaw('wake:watcher:01NOSUCHREGISTRATION000000/x', { source: 'stranger', fireId: 'f-1' });
    await drain();
    expect(h.answered).toEqual([]);
    const row = h.db
      .select()
      .from(turnEffects)
      .where(eq(turnEffects.key, 'wake:watcher:01NOSUCHREGISTRATION000000/x'))
      .get();
    expect(row?.state).toBe('dropped');
    expect(JSON.parse(row!.outcome!)).toMatchObject({ reason: 'unknown_source' });
    expect(h.db.select().from(turnRuns).all()).toEqual([]);
  });
});

describe('a watcher’s wake that expires before its run (§5.4)', () => {
  it('gets outcome expired and tells the person once, never the chat', async () => {
    h = boot();
    const reg = register(h.now() + 20 * DAY);
    const saved = await fire(reg.id);
    // The worker never takes it; its seven days pass.
    h.advance(7 * DAY + 1);
    await drain(4);
    h.advance(HOUR);
    await drain(4);

    expect(h.record().wakes.fireById(saved.fireId)).toMatchObject({
      runId: null,
      outcome: 'expired',
    });
    expect(h.answered).toEqual([]);
    const notices = h.db
      .select()
      .from(turnEffects)
      .where(eq(turnEffects.kind, 'notify_person'))
      .all();
    expect(notices.map((row) => row.key)).toEqual([`notify:wake-fire:${saved.fireId}:expired`]);
    const rows = h.db
      .select()
      .from(notifications)
      .where(eq(notifications.kind, 'wake.expired'))
      .all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      title: 'The PR Watcher app couldn’t wake a chat',
      sessionId: h.sessionId,
    });
    // The watch itself goes on: only that wake was lost.
    expect(h.record().wakes.get(reg.id)?.state).toBe('active');
  });

  it('gives DorkOS’s own ended notice its outcome, but no inbox row blaming the app', async () => {
    h = boot();
    const reg = register(h.now() + 20 * DAY);
    h.record().wakes.end(reg.id, 'cancelled', 'person');
    h.advance(7 * DAY + 1);
    await drain(4);
    h.advance(HOUR);
    await drain(4);

    expect(firesOf(reg.id, 'dorkos.ended')[0]).toMatchObject({ runId: null, outcome: 'expired' });
    expect(h.answered).toEqual([]);
    expect(
      h.db.select().from(turnEffects).where(eq(turnEffects.kind, 'notify_person')).all()
    ).toEqual([]);
  });
});

describe('a watch whose chat stays on the computer its agent left', () => {
  const cards = () =>
    h.db.select().from(notifications).where(eq(notifications.kind, 'wake.expired')).all();

  it('ends without a turn, and tells the person once however many updates waited', async () => {
    h = boot(() => ({ computerName: 'Garage box' }));
    const reg = register();
    const first = await fire(reg.id);
    const second = await fire(reg.id, 'pr-123:closed');
    await drain(8);

    expect(h.record().wakes.get(reg.id)?.state).not.toBe('active');
    expect(h.answered).toEqual([]);
    expect(h.db.select().from(turnRuns).all()).toEqual([]);
    for (const { fireId } of [first, second]) {
      expect(h.record().wakes.fireById(fireId)).toMatchObject({ runId: null });
      expect(h.record().wakes.fireById(fireId)?.outcome).not.toBeNull();
    }
    expect(cards()).toHaveLength(1);
    expect(cards()[0]).toMatchObject({
      title: 'The PR Watcher app couldn’t wake a chat',
      body: 'The chat’s agent moved, so this app’s updates to it stopped. Use a new chat.',
      sessionId: h.sessionId,
    });
  });

  it('raises no card in the app’s name for DorkOS’s own ended notice', async () => {
    h = boot(() => ({}));
    const reg = register();
    h.record().wakes.end(reg.id, 'cancelled', 'person');
    await drain(6);
    expect(firesOf(reg.id, 'dorkos.ended')).toHaveLength(1);
    expect(h.answered).toEqual([]);
    expect(cards()).toEqual([]);
  });

  it('goes on as before while the chat can take a turn', async () => {
    h = boot(() => undefined);
    const reg = register();
    const { fireId } = await fire(reg.id);
    await drain();
    expect(h.answered).toEqual([h.record().wakes.fireById(fireId)!.content]);
    expect(h.record().wakes.get(reg.id)?.state).toBe('active');
  });
});

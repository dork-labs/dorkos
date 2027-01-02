/**
 * Reports to a parent chat that stays on a computer its agent left (spec
 * `space-computer-contract` §9): one card a day for them all, each on record, and
 * the usual tries when where the parent stays can't be read.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { notifications, roomReportOutbox } from '@dorkos/db';
import { NotificationService } from '../../../notifications/notification-service.js';
import { NotificationStore } from '../../../notifications/notification-store.js';
import { HandoffOutboxStore } from '../../../rooms/handoff/outbox/handoff-outbox-store.js';
import { ChatReportBack } from '../chat-report-back.js';
import { notifyUndeliveredReport } from '../report-undelivered.js';
import { AT, closeReportFixture, fixture, PATH } from './report-back-restart.fixture.js';

afterEach(() => {
  vi.useRealTimers();
  closeReportFixture();
});

it.each(['saved', 'live'] as const)(
  'keeps trying a %s report when where its parent stays cannot be read, then raises its card',
  async (kind) => {
    const { db, send, deps } = fixture();
    const delay = vi.fn(async (_ms: number) => {});
    const service = new NotificationService(new NotificationStore(db));
    const staysOn = () => {
      throw new Error('agent list not loaded');
    };
    const reporter = new ChatReportBack({
      ...deps,
      delay,
      holdsBackgroundWork: async () => false,
      staysOn,
      onUndelivered: (report) =>
        notifyUndeliveredReport(report, {
          titleOf: async () => 'River work',
          agentPathOf: async () => PATH,
          agentIdOf: () => 'river',
          staysOn,
          notify: service.notify.bind(service),
        }),
      ...(kind === 'saved' ? { outbox: new HandoffOutboxStore(db) } : {}),
    });
    await reporter.onTurnEnd('child', null, { to: Date.parse(AT) });
    await vi.waitFor(() => expect(db.select().from(notifications).all()).toHaveLength(1));
    // More waits than the one for the turn's last words: it was tried again.
    expect(delay.mock.calls.length).toBeGreaterThan(1);
    expect(send).not.toHaveBeenCalled();
    if (kind === 'saved')
      expect(db.select().from(roomReportOutbox).get()).toMatchObject({
        state: 'declined',
        noticeState: 'accepted',
      });
  }
);

it('raises one card a day for the reports to a parent that stays behind, each report on record', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(AT) });
  const { db, deps } = fixture();
  const service = new NotificationService(new NotificationStore(db));
  const staysOn = () => ({ computerName: 'Garage box' });
  const reporter = new ChatReportBack({
    ...deps,
    holdsBackgroundWork: async () => false,
    staysOn,
    outbox: new HandoffOutboxStore(db),
    onUndelivered: (report) =>
      notifyUndeliveredReport(report, {
        titleOf: async () => 'River work',
        agentPathOf: async () => PATH,
        agentIdOf: () => 'river',
        staysOn,
        notify: service.notify.bind(service),
      }),
  });
  const HOUR = 60 * 60_000;
  const cardsAfter = async (hours: number) => {
    vi.setSystemTime(Date.parse(AT) + hours * HOUR);
    await reporter.onTurnEnd('child', null, { to: Date.now() });
    return db.select().from(notifications).all().length;
  };
  expect(await cardsAfter(0)).toBe(1);
  expect(await cardsAfter(1)).toBe(1);
  expect(await cardsAfter(23)).toBe(1);
  expect(await cardsAfter(25)).toBe(2);
  const rows = db.select().from(roomReportOutbox).all();
  expect(rows.map((row) => [row.state, row.noticeState])).toEqual(
    Array(4).fill(['declined', 'accepted'])
  );
});

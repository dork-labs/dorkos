/** A report carries the limit of the API key whose work its turn did, and no other turn's. */
import { afterEach, expect, it } from 'vitest';
import { HandoffOutboxStore } from '../../../rooms/handoff/outbox/handoff-outbox-store.js';
import { ChatReportBack } from '../chat-report-back.js';
import { AT, closeReportFixture, fixture } from './report-back-restart.fixture.js';

afterEach(closeReportFixture);

it.each(['saved over a restart', 'that could not be saved'] as const)(
  'sends a report %s with the API key’s limit its turn had, not the chat’s later one',
  async (how) => {
    const { db, open, send, deps } = fixture();
    const KEY_ACT = { asks: 'when-risky', reach: 'edit', byKey: true } as const;
    const saves = how === 'saved over a restart';
    let limit: typeof KEY_ACT | undefined = KEY_ACT;
    if (!saves)
      db.$client.exec(
        "CREATE TRIGGER report_disk_fault BEFORE INSERT ON room_report_outbox BEGIN SELECT RAISE(ABORT, 'disk write failed'); END"
      );
    const first = new ChatReportBack({
      ...deps,
      holdsBackgroundWork: async () => saves,
      keyLimitOfTurn: () => limit,
      outbox: new HandoffOutboxStore(db),
    });
    const ended = first.onTurnEnd('child', null, { to: Date.parse(AT) });
    limit = undefined;
    await ended;
    if (saves) {
      await new ChatReportBack({
        ...deps,
        holdsBackgroundWork: async () => false,
        keyLimitOfTurn: () => undefined,
        outbox: new HandoffOutboxStore(open()),
      }).recoverPending();
    }
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]![0].keyLimitAtTurnEnd).toEqual(KEY_ACT);
  }
);

it('sends a report with no limit when no API key’s work was behind its turn', async () => {
  const { db, send, deps } = fixture();
  await new ChatReportBack({
    ...deps,
    holdsBackgroundWork: async () => false,
    keyLimitOfTurn: () => undefined,
    outbox: new HandoffOutboxStore(db),
  }).onTurnEnd('child', null, { to: Date.parse(AT) });
  expect(send.mock.calls[0]![0]).not.toHaveProperty('keyLimitAtTurnEnd');
});

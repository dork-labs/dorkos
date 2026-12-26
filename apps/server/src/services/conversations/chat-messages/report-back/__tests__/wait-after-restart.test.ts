/** DOR-5677: a card a spin-off left open when DorkOS restarted reaches its parent once. */
import { expect, it, vi } from 'vitest';
import { roomReportOutbox } from '@dorkos/db';
import { LATER_WAIT_MS } from '../wait-reports.js';
import {
  hold,
  pollCycle,
  restarted,
  secondCardWaiting,
  useReportHome,
  world,
  type ReportWorld,
} from './report-world.js';

useReportHome();

it.each([
  ['still open: it reports, once, when its two minutes are up', true, 2],
  ['answered meanwhile: it says nothing', false, 1],
])('looks at a waiting card after a restart, %s', async (_name, open, reports) => {
  const w = world();
  await secondCardWaiting(w);
  // The next boot has no live chat state, only what was saved.
  const boot = await restarted(w, { statusOf: () => null, openAskIds: () => undefined });
  w.cards.set('card-2', open);
  await boot.twoMinutes();
  expect(w.send).toHaveBeenCalledTimes(reports);
});

it('does not report a card again after a restart', async () => {
  const w = world();
  await w.feed({ type: 'turn_start' }, hold('card-1'));
  const boot = await restarted(w);
  await expect(boot.asks('card-1')).resolves.toBe(false);
  expect(w.send).toHaveBeenCalledOnce();
});

it('reports a card still waiting for its look when the agent asks again after a restart', async () => {
  const w = world();
  await secondCardWaiting(w);
  const boot = await restarted(w);
  await expect(boot.asks('card-2')).resolves.toBe(true);
  // The look saved before the restart adds nothing.
  await boot.twoMinutes();
  expect(boot.heard()).toEqual(['Needs the person']);
});

it.each([
  ['says it needs the person while the card is still open', true, 'needs-you'],
  ['says it finished once the card is answered', false, 'finished'],
])('a turn resumed after a restart ends: it %s, once', async (_name, open, reason) => {
  const w = world();
  await secondCardWaiting(w);
  const boot = await restarted(w);
  w.cards.set('card-2', open);
  await expect(boot.ends()).resolves.toBe(reason);
  await boot.twoMinutes();
  expect(boot.heard()).toHaveLength(1);
});

it('reports once when the agent asks again on a new card after a restart', async () => {
  const w = world();
  await secondCardWaiting(w);
  const boot = await restarted(w);
  w.cards.set('card-3', true);
  // The older card's look falls due while the new card's report is being got ready.
  await Promise.all([boot.asks('card-3'), boot.twoMinutes()]);
  await boot.twoMinutes();
  expect(boot.heard()).toEqual(['Needs the person']);
  const states = w.db.select({ state: roomReportOutbox.state }).from(roomReportOutbox).all();
  expect(states.map((row) => row.state).sort()).toEqual(['delivered', 'delivered', 'superseded']);
});

it('keeps the older card’s look when the new card’s report could not be sent', async () => {
  const w = world();
  await secondCardWaiting(w);
  const boot = await restarted(w);
  w.cards.set('card-3', true);
  w.send.mockRejectedValueOnce(new Error('The parent chat is unavailable.'));
  await boot.asks('card-3');
  await boot.twoMinutes();
  expect(w.send).toHaveBeenCalledTimes(3);
  // Heard at its look: the turn's end reports as an ordinary one.
  w.cards.set('card-3', false);
  await expect(boot.ends()).resolves.toBe('finished');
});

/** An old card the parent heard of is still open, and a newer one waits for its look. */
async function oldCardOpen(): Promise<ReportWorld> {
  const w = world();
  w.cards.set('old', true);
  await w.feed(...pollCycle('old'));
  w.send.mockClear();
  await secondCardWaiting(w);
  return w;
}

it('still reports the newer card when the agent asks again on an older, told one', async () => {
  const w = await oldCardOpen();
  const boot = await restarted(w);
  await expect(boot.asks('old')).resolves.toBe(false);
  await boot.twoMinutes();
  expect(boot.heard()).toEqual(['Needs the person']);
  await expect(boot.ends()).resolves.toBe('finished');
});

it('says so when that turn ends before the newer card’s look', async () => {
  const boot = await restarted(await oldCardOpen());
  await boot.asks('old');
  await expect(boot.ends()).resolves.toBe('needs-you');
  await boot.twoMinutes();
  expect(boot.heard()).toEqual(['Needs the person']);
});

it('looks at the newer card on time when the turn was torn down with no restart', async () => {
  const w = await oldCardOpen();
  w.reportBack.onTurnCutOff('child');
  await w.reportBack.onWaiting('child', { key: 'child:ask:old', what: 'x', card: 'old' });
  await w.pass(LATER_WAIT_MS);
  // The outbox worker hands the saved look back.
  for (const row of w.deps.outbox!.reports.unsent('child')) await w.reportBack.replaySaved(row);
  expect(w.send).toHaveBeenCalledTimes(2);
});

async function secondWaiting(): Promise<ReportWorld> {
  const w = world();
  await secondCardWaiting(w);
  return w;
}

/** After a restart, a new card's report is on its way until `land` settles it. */
async function newCardSending(w: ReportWorld) {
  const boot = await restarted(w);
  w.cards.set('card-3', true);
  let land = (_arrives: boolean) => {};
  w.send.mockImplementationOnce(
    () =>
      new Promise((resolve, reject) => {
        land = (arrives) => (arrives ? resolve({}) : reject(new Error('Unavailable.')));
      })
  );
  const sending = boot.asks('card-3');
  await w.pass(0);
  return {
    ...boot,
    async lands(arrives: boolean) {
      land(arrives);
      await sending;
    },
  };
}

it('says a card waits only once when the turn ends while its report is being sent', async () => {
  const boot = await newCardSending(await secondWaiting());
  await expect(boot.ends()).resolves.toBe('finished');
  await boot.lands(true);
  await boot.twoMinutes();
  expect(boot.heard().filter((summary) => summary === 'Needs the person')).toHaveLength(1);
});

it.each([
  ['arrives: nothing more', true, 1],
  ['fails: the older card still reports', false, 2],
])('an older card asked again while a new one’s report %s', async (_name, arrives, sends) => {
  const boot = await newCardSending(await secondWaiting());
  await boot.asks('card-2');
  await boot.twoMinutes();
  expect(boot.heard()).toHaveLength(1);
  await boot.lands(arrives);
  await boot.twoMinutes();
  expect(boot.heard()).toHaveLength(sends);
});

it('says nothing for a new card beside one whose look just reported', async () => {
  const w = world();
  await secondCardWaiting(w);
  const boot = await restarted(w);
  await boot.asks('card-1');
  await boot.twoMinutes();
  w.cards.set('card-3', true);
  await boot.asks('card-3');
  expect(boot.heard()).toEqual(['Needs the person']);
});

it('sends a new card’s report under the marks of the older card it speaks for', async () => {
  const w = world();
  let marks = {};
  w.deps.marksOfTurn = () => marks;
  marks = { outsider: true };
  await secondCardWaiting(w);
  marks = {};
  const boot = await restarted(w);
  w.cards.set('card-3', true);
  await boot.asks('card-3');
  expect(w.send.mock.calls[1]![0].marksAtTurnEnd).toEqual({ outsider: true });
});

it('says two left cards wait only once when the turn ends while a look is being sent', async () => {
  const w = await oldCardOpen();
  w.cards.set('card-4', true);
  await w.feed(hold('card-4'));
  const boot = await restarted(w);
  await boot.asks('old');
  let land = () => {};
  w.send.mockImplementationOnce(() => new Promise((resolve) => (land = () => resolve({}))));
  await boot.twoMinutes();
  await boot.ends();
  land();
  await w.pass(0);
  expect(boot.heard().filter((summary) => summary === 'Needs the person')).toHaveLength(1);
});

it('still reports the newer card when the agent asks again on both', async () => {
  const boot = await restarted(await oldCardOpen());
  await boot.asks('old');
  await boot.asks('card-2');
  await expect(boot.ends()).resolves.toBe('needs-you');
});

it.each(['the read fails', 'one saved row is unreadable'])(
  'still reports a turn’s end when %s',
  async (broken) => {
    const w = world();
    await secondCardWaiting(w);
    const boot = await restarted(w);
    if (broken === 'the read fails') {
      vi.spyOn(boot.outbox.reports, 'unsent').mockImplementation(() => {
        throw new Error('disk read failed');
      });
    } else {
      const [row] = boot.outbox.reports.unsent('child');
      w.db
        .insert(roomReportOutbox)
        .values({ ...row!, id: 'bad', payloadJson: '{}' })
        .run();
    }
    await boot.ends();
    expect(boot.heard()).toHaveLength(1);
    // What the card was saved under is unknown, so the report never goes as clean.
    if (broken === 'one saved row is unreadable')
      expect(w.send.mock.lastCall![0].marksAtTurnEnd).toEqual({ outsider: true });
  }
);

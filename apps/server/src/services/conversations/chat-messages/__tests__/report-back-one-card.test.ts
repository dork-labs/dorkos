/**
 * DOR-5728: a spin-off waiting on one card reports once, however often the card re-announces,
 * and a wait counts as reported only once its report went. DOR-5677: however many cards one turn
 * raises, the parent hears that the chat waits, not each card. Driven through a real projector's
 * blocked announces, the real wait key and a real report outbox. A restart in the middle is
 * `report-back/__tests__/wait-after-restart.test.ts`.
 */
import { expect, it } from 'vitest';
import { roomReportOutbox } from '@dorkos/db';
import type { SessionStatus } from '@dorkos/shared/session-stream';
import { LATER_WAIT_MS } from '../report-back/wait-reports.js';
import {
  ask,
  hold,
  pollCycle,
  secondCardWaiting,
  useReportHome,
  world,
} from '../report-back/__tests__/report-world.js';

useReportHome();

it('sends one report for one card the agent asks about across many turns', async () => {
  const { send, feed } = world();
  for (let turn = 0; turn < 5; turn += 1) await feed(...pollCycle('card-1'));
  expect(send).toHaveBeenCalledOnce();
});

it('reports again for a new card', async () => {
  const { send, feed } = world();
  await feed(...pollCycle('card-1'), ...pollCycle('card-1'));
  await feed(...pollCycle('card-2'), ...pollCycle('card-2'));
  expect(send).toHaveBeenCalledTimes(2);
});

it('sends one report for an open ask through every blocked announce', async () => {
  const { send, feed } = world();
  await feed({ type: 'turn_start' }, ask('ask-1'));
  // A background job starting re-announces `blocked` while the same ask stays open.
  await feed({ type: 'subagent_update', taskId: 'job-1', status: 'running', description: 'CI' });
  expect(send).toHaveBeenCalledOnce();
});

it('delivers a card on the next look when its first report could not be sent', async () => {
  const { db, deps, send, feed } = world();
  const states = () =>
    db
      .select()
      .from(roomReportOutbox)
      .all()
      .filter((row) => deps.outbox!.reports.decode(row).kind === 'waiting')
      .map((row) => row.state)
      .sort();
  send.mockRejectedValueOnce(new Error('The parent chat is unavailable.'));
  await feed(...pollCycle('card-1'));
  expect(states()).toEqual(['interrupted']);
  await feed(...pollCycle('card-1'));
  await feed(...pollCycle('card-1'));
  expect(send).toHaveBeenCalledTimes(2);
  expect(states()).toEqual(['delivered', 'interrupted']);
});

it('says nothing more for a question that opens beside a card already reported', async () => {
  const { send, feed } = world();
  await feed({ type: 'turn_start' }, hold('card-1'));
  // It says it started before the held call, so it sorts first.
  await feed({ ...ask('ask-1'), startedAt: Date.now() - 60_000 });
  expect(send).toHaveBeenCalledOnce();
});

it('sends one report for several different cards raised in one turn', async () => {
  const { send, feed, pass } = world();
  await feed({ type: 'turn_start' }, hold('card-1'), hold('card-2'), ask('ask-3'), ask('ask-4'));
  // The first is answered and the rest still wait: the parent already knows the chat is stuck.
  await feed({ type: 'capability_approval_resolved', approvalId: 'card-1', outcome: 'granted' });
  await pass(LATER_WAIT_MS * 2);
  expect(send).toHaveBeenCalledOnce();
});

it('sends one report for cards that open while the first is still being reported', async () => {
  const { send, together } = world();
  await together({ type: 'turn_start' }, hold('card-1'), {
    ...ask('ask-1'),
    startedAt: Date.now() - 60_000,
  });
  expect(send).toHaveBeenCalledOnce();
});

it('reports the next card when the first is answered before its report goes', async () => {
  const { send, together } = world();
  await together({ type: 'turn_start' }, ask('ask-1'), ask('ask-2'), {
    type: 'interaction_resolved',
    id: 'ask-1',
  });
  expect(send).toHaveBeenCalledOnce();
});

it('sends exactly one report, for the first, when 25 cards are answered one by one', async () => {
  const { send, feed, cards, pass } = world();
  await feed({ type: 'turn_start' });
  for (let n = 1; n <= 25; n += 1) {
    cards.set(`card-${n}`, true);
    await feed(hold(`card-${n}`));
    await pass(5_000);
    cards.set(`card-${n}`, false);
    await feed({
      type: 'capability_approval_resolved',
      approvalId: `card-${n}`,
      outcome: 'granted',
    });
  }
  await pass(LATER_WAIT_MS);
  await feed({ type: 'turn_end' });
  expect(send).toHaveBeenCalledOnce();
});

it('reports a new card after an answered one once it has sat unanswered for two minutes', async () => {
  const { send, feed, pass } = world();
  await feed({ type: 'turn_start' }, ask('ask-1'));
  await feed({ type: 'interaction_resolved', id: 'ask-1' }, ask('ask-2'));
  await pass(30_000);
  await feed(ask('ask-3'));
  await pass(LATER_WAIT_MS - 30_001);
  expect(send).toHaveBeenCalledOnce();
  await pass(1);
  expect(send).toHaveBeenCalledTimes(2);
  // That report spoke for the third card too.
  await pass(LATER_WAIT_MS);
  expect(send).toHaveBeenCalledTimes(2);
});

it('does not count a card whose call ran out of time as answered', async () => {
  const { send, feed, cards, pass } = world();
  await feed({ type: 'turn_start' });
  for (const id of ['card-1', 'card-2', 'card-3']) {
    cards.set(id, true);
    await feed(hold(id));
    await pass(LATER_WAIT_MS);
    await feed({ type: 'capability_approval_resolved', approvalId: id, outcome: 'timeout' });
  }
  expect(send).toHaveBeenCalledOnce();
});

it('reports at once when the turn ends on a card the parent has not heard of', async () => {
  const { send, feed, cards, pass } = world();
  cards.set('card-1', true);
  await feed({ type: 'turn_start' }, hold('card-1'));
  cards.set('card-1', false);
  await feed({ type: 'capability_approval_resolved', approvalId: 'card-1', outcome: 'granted' });
  cards.set('card-2', true);
  await feed(hold('card-2'));
  expect(send).toHaveBeenCalledOnce();
  await feed({ type: 'turn_end' });
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1]![1].summary).toBe('Needs the person');
  // Its two minutes, and the agent asking again next turn, add nothing.
  await pass(LATER_WAIT_MS);
  await feed(...pollCycle('card-2'));
  expect(send).toHaveBeenCalledTimes(2);
});

it('adds nothing at the turn’s end for a card already reported', async () => {
  const { send, feed, cards } = world();
  cards.set('card-1', true);
  await feed({ type: 'turn_start' }, hold('card-1'), { type: 'turn_end' });
  expect(send).toHaveBeenCalledOnce();
});

it('stops asking about a card after three tries that could not be sent', async () => {
  const { send, feed } = world();
  send.mockRejectedValue(new Error('The parent chat is unavailable.'));
  for (let turn = 0; turn < 5; turn += 1) await feed(...pollCycle('card-1'));
  expect(send).toHaveBeenCalledTimes(3);
});

it('reports a card still waiting for its look when its turn was torn down and it asks again', async () => {
  const w = world();
  await secondCardWaiting(w);
  w.reportBack.onTurnCutOff('child');
  await w.feed(hold('card-2'));
  await w.pass(LATER_WAIT_MS);
  expect(w.send).toHaveBeenCalledTimes(2);
});

it('still reports when the turn ends while a due look reads the chat', async () => {
  const w = world();
  await secondCardWaiting(w);
  let read = () => {};
  w.deps.history = () => new Promise((resolve) => (read = () => resolve([])));
  await w.pass(LATER_WAIT_MS);
  w.deps.history = async () => [];
  await w.feed({ type: 'turn_end' });
  read();
  await w.pass(0);
  expect(w.send).toHaveBeenCalledTimes(2);
});

it('does not count a card as told when its turn ends with another report', async () => {
  const w = world();
  await secondCardWaiting(w);
  w.cards.set('card-3', true);
  await w.feed(hold('card-3'));
  const failed = { ...w.projector.getStatus(), lifecycle: 'error' } as SessionStatus;
  await w.reportBack.onTurnEnd('child', failed, { to: Date.now() });
  expect(w.send.mock.calls[1]![1].summary).not.toBe('Needs the person');
  await w.reportBack.onWaiting('child', { key: 'child:ask:card-3', what: 'x', card: 'card-3' });
  expect(w.send).toHaveBeenCalledTimes(3);
});

it('reports a card that joined a report which could not be sent', async () => {
  const w = world();
  w.send.mockRejectedValueOnce(new Error('The parent chat is unavailable.'));
  w.cards.set('card-1', true);
  w.cards.set('card-2', true);
  await w.together({ type: 'turn_start' }, hold('card-1'), hold('card-2'));
  expect(w.send).toHaveBeenCalledOnce();
  w.cards.set('card-1', false);
  await w.feed({ type: 'turn_end' });
  expect(w.send).toHaveBeenCalledTimes(2);
  expect(w.send.mock.calls[1]![1].summary).toBe('Needs the person');
});

it('sends a chat’s words under the marks it has once they are read', async () => {
  const w = world();
  let marks = {};
  w.deps.marksOfTurn = () => marks;
  w.deps.history = async () => {
    marks = { outsider: true };
    return [];
  };
  w.cards.set('card-1', true);
  await w.feed({ type: 'turn_start' }, hold('card-1'));
  expect(w.send.mock.calls[0]![0].marksAtTurnEnd).toEqual({ outsider: true });
});

it('sends one report for a failed card and the ones that joined it, once the retry goes', async () => {
  const w = world();
  w.send.mockRejectedValueOnce(new Error('The parent chat is unavailable.'));
  w.cards.set('card-1', true);
  w.cards.set('card-2', true);
  await w.together({ type: 'turn_start' }, hold('card-1'), hold('card-2'));
  await w.feed({ type: 'subagent_update', taskId: 'job-1', status: 'running', description: 'CI' });
  await w.feed({ type: 'turn_end' });
  // The try that failed, and the one that went.
  expect(w.send).toHaveBeenCalledTimes(2);
});

it('reports a card a failed report spoke for once the card retried before it is answered', async () => {
  const w = world();
  w.send.mockRejectedValueOnce(new Error('The parent chat is unavailable.'));
  w.cards.set('card-1', true);
  w.cards.set('card-2', true);
  await w.together({ type: 'turn_start' }, hold('card-1'), hold('card-2'));
  // Both are announced again, and the first is answered while its new report settles.
  const again = w.feed({
    type: 'subagent_update',
    taskId: 'job-1',
    status: 'running',
    description: 'CI',
  });
  w.cards.set('card-1', false);
  await again;
  expect(w.send).toHaveBeenCalledTimes(2);
});

it('keeps the marks a waiting card was saved under when a later turn reports it', async () => {
  const w = world();
  let marks = {};
  w.deps.marksOfTurn = () => marks;
  marks = { outsider: true };
  await secondCardWaiting(w);
  w.reportBack.onTurnCutOff('child');
  marks = {};
  // It asks again and the turn ends at once, while the report is being got ready.
  await w.together(hold('card-2'), { type: 'turn_end' });
  expect(w.send).toHaveBeenCalledTimes(2);
  expect(w.send.mock.calls[1]![0].marksAtTurnEnd).toEqual({ outsider: true });
});

/**
 * DOR-5728: a spin-off waiting on one card reports once, however often the card re-announces,
 * and a wait counts as reported only once its report went. DOR-5677: however many cards one turn
 * raises, the parent hears that the chat waits, not each card. Driven through a real projector's
 * blocked announces, the real wait key and a real report outbox.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  agents,
  createDb,
  roomReportOutbox,
  runMigrations,
  sessionMetadata,
  sessionStartedBy,
  type Db,
} from '@dorkos/db';
import {
  SessionStateProjector,
  onProjectorInteractionChange,
  onProjectorStatusChange,
  onProjectorTurnBoundary,
  type RawSessionEvent,
} from '../../../session/session-state-projector.js';
import type { SessionStatus } from '@dorkos/shared/session-stream';
import { HandoffOutboxStore } from '../../../rooms/handoff/outbox/handoff-outbox-store.js';
import { ChatReportBack, type ChatReportBackDeps } from '../chat-report-back.js';
import { waitReporter } from '../report-back/wait-asks.js';
import { LATER_WAIT_MS } from '../report-back/wait-reports.js';

const AT = '2026-12-19T12:00:00.000Z';
const PATH = '/agents/river';
let home: string | undefined;
const handles: Db[] = [];
const offs: Array<() => void> = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(AT) });
});

afterEach(() => {
  vi.useRealTimers();
  for (const off of offs.splice(0)) off();
  for (const db of handles.splice(0)) if (db.$client.open) db.$client.close();
  if (home) rmSync(home, { recursive: true, force: true });
  home = undefined;
});

function openDb(): Db {
  home ??= mkdtempSync(join(tmpdir(), 'report-one-card-'));
  const db = createDb(join(home, 'reports.sqlite'));
  handles.push(db);
  runMigrations(db);
  return db;
}

/** A spin-off "child" of "parent", watched the way the wiring watches it. */
function world() {
  const db = openDb();
  db.insert(agents)
    .values({
      id: 'river',
      name: 'river',
      runtime: 'claude-code',
      projectPath: PATH,
      registeredAt: AT,
      updatedAt: AT,
    })
    .run();
  for (const sessionId of ['child', 'parent'])
    db.insert(sessionMetadata)
      .values({
        sessionId,
        runtime: 'claude-code',
        agentPath: PATH,
        launchOrigin: 'interactive',
        createdAt: AT,
      })
      .run();
  db.insert(sessionStartedBy)
    .values({
      sessionId: 'child',
      kind: 'chat',
      startedBySessionId: 'parent',
      reportBack: true,
      createdAt: AT,
    })
    .run();
  const projector = new SessionStateProjector('child');
  projector.cwd = PATH;
  /** DorkOS cards by id: true while unanswered, also once their held call has given up. */
  const cards = new Map<string, boolean>();
  const looks: Array<{ at: number; run: () => void }> = [];
  const send = vi.fn().mockResolvedValue({ messageId: 'm', chatId: 'parent', status: 'queued' });
  const deps: ChatReportBackDeps = {
    outbox: new HandoffOutboxStore(db),
    service: { send },
    store: { listStopsOf: () => [], latestInterruptFrom: () => undefined },
    reportTargetOf: () => ({ parentSessionId: 'parent' }),
    agentPathOf: async () => PATH,
    holdsBackgroundWork: async () => false,
    statusOf: () => projector.getStatus(),
    history: async () => [],
    delay: async () => {},
    later: (ms, run) => void looks.push({ at: Date.now() + ms, run }),
    now: () => Date.now(),
    openAskIds: () => projector.openAskIds(),
    cardOpen: (id) => cards.get(id),
  };
  const reportBack = new ChatReportBack(deps);
  const report = waitReporter(
    reportBack,
    () => projector.openAskIds(),
    () => undefined
  );
  const waits: Promise<boolean>[] = [];
  const ends: Promise<unknown>[] = [];
  // The wiring's two triggers: a move to `blocked`, and a card opening.
  offs.push(
    onProjectorStatusChange(({ sessionId, status }) => {
      if (sessionId === 'child' && status.lifecycle === 'blocked') waits.push(report(sessionId));
    }),
    onProjectorInteractionChange((change) => {
      if (change.sessionId === 'child' && change.type === 'pending')
        waits.push(report(change.sessionId));
    }),
    onProjectorTurnBoundary((sessionId, kind) => {
      if (sessionId === 'child' && kind === 'turn_end')
        ends.push(reportBack.onTurnEnd(sessionId, projector.getStatus(), { to: Date.now() }));
    })
  );
  const settle = async () => {
    await Promise.all(waits.splice(0));
    await Promise.all(ends.splice(0));
  };
  /** Let time pass, running every look that falls due. */
  async function pass(ms: number): Promise<void> {
    vi.setSystemTime(Date.now() + ms);
    for (const look of looks.splice(0)) {
      if (look.at > Date.now()) looks.push(look);
      else look.run();
    }
    for (let i = 0; i < 12; i += 1) await new Promise((resolve) => setImmediate(resolve));
  }
  /** Feed events, letting every wait each one starts finish before the next. */
  async function feed(...events: object[]): Promise<void> {
    for (const event of events) {
      projector.ingest(event as RawSessionEvent);
      await settle();
    }
  }
  /** Feed events at once, so each wait is still reporting when the next event lands. */
  async function together(...events: object[]): Promise<void> {
    for (const event of events) projector.ingest(event as RawSessionEvent);
    await settle();
  }
  return { db, deps, send, projector, feed, together, cards, pass, reportBack };
}

const hold = (approvalId: string) => ({
  type: 'capability_approval_required',
  approval: {
    approvalId,
    capabilityId: 'mcp.add',
    capabilityTitle: 'Add an MCP server',
    tier: 'destructive' as const,
    summary: 'River wants to run "Add an MCP server"',
    hasAgentPath: true,
    requestedAt: AT,
    expiresAt: new Date(Date.parse(AT) + 7_200_000).toISOString(),
  },
  startedAt: Date.now(),
  capMs: 45_000,
});

/** The agent's held call ran out its cap and the turn ended; it asks again next turn. */
const pollCycle = (approvalId: string) => [
  { type: 'turn_start' },
  hold(approvalId),
  { type: 'turn_end' },
];

const ask = (id: string) => ({
  type: 'approval_required',
  id,
  startedAt: Date.now(),
  remainingMs: 600_000,
  toolName: 'Bash',
  input: '{}',
  hasSuggestions: false,
});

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

it.each([
  ['still open: it reports, once, when its two minutes are up', true, 2],
  ['answered meanwhile: it says nothing', false, 1],
])('looks at a waiting card after a restart, %s', async (_name, open, reports) => {
  const { deps, send, feed, cards, reportBack } = world();
  cards.set('card-1', true);
  await feed({ type: 'turn_start' }, hold('card-1'));
  cards.set('card-1', false);
  await feed({ type: 'capability_approval_resolved', approvalId: 'card-1', outcome: 'granted' });
  cards.set('card-2', true);
  await feed(hold('card-2'));
  // The server stops. The next boot has no live chat state, only what was saved.
  reportBack.stop();
  vi.setSystemTime(Date.now() + 60_000);
  cards.set('card-2', open);
  const looks: Array<() => void> = [];
  const after = new ChatReportBack({
    ...deps,
    outbox: new HandoffOutboxStore(openDb()),
    statusOf: () => null,
    openAskIds: () => undefined,
    later: (_ms, run) => void looks.push(run),
  });
  await after.recoverPending();
  expect(send).toHaveBeenCalledOnce();
  vi.setSystemTime(Date.now() + LATER_WAIT_MS);
  for (const look of looks.splice(0)) look();
  for (let i = 0; i < 12; i += 1) await new Promise((resolve) => setImmediate(resolve));
  expect(send).toHaveBeenCalledTimes(reports);
});

it('stops asking about a card after three tries that could not be sent', async () => {
  const { send, feed } = world();
  send.mockRejectedValue(new Error('The parent chat is unavailable.'));
  for (let turn = 0; turn < 5; turn += 1) await feed(...pollCycle('card-1'));
  expect(send).toHaveBeenCalledTimes(3);
});

it('does not report a card again after a restart', async () => {
  const { deps, send, projector, feed } = world();
  await feed({ type: 'turn_start' }, hold('card-1'));
  expect(send).toHaveBeenCalledOnce();
  const after = new ChatReportBack({ ...deps, outbox: new HandoffOutboxStore(openDb()) });
  const report = waitReporter(
    after,
    () => projector.openAskIds(),
    () => undefined
  );
  await expect(report('child')).resolves.toBe(false);
  expect(send).toHaveBeenCalledOnce();
});

/** One turn whose first card was reported and answered, and whose second waits for its look. */
async function secondCardWaiting(w: ReturnType<typeof world>): Promise<void> {
  w.cards.set('card-1', true);
  await w.feed({ type: 'turn_start' }, hold('card-1'));
  w.cards.set('card-1', false);
  await w.feed({
    type: 'capability_approval_resolved',
    approvalId: 'card-1',
    outcome: 'granted',
  });
  w.cards.set('card-2', true);
  await w.feed(hold('card-2'));
  expect(w.send).toHaveBeenCalledOnce();
}

it('reports a card still waiting for its look when the agent asks again after a restart', async () => {
  const w = world();
  await secondCardWaiting(w);
  w.reportBack.stop();
  const looks: Array<() => void> = [];
  const after = new ChatReportBack({
    ...w.deps,
    outbox: new HandoffOutboxStore(openDb()),
    later: (_ms, run) => void looks.push(run),
  });
  await after.recoverPending();
  const report = waitReporter(
    after,
    () => ['card-2'],
    () => undefined
  );
  await expect(report('child')).resolves.toBe(true);
  expect(w.send).toHaveBeenCalledTimes(2);
  // The look saved before the restart adds nothing.
  vi.setSystemTime(Date.now() + LATER_WAIT_MS);
  for (const look of looks.splice(0)) look();
  await w.pass(0);
  expect(w.send).toHaveBeenCalledTimes(2);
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

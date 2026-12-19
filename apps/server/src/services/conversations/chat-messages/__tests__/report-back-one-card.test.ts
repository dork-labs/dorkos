/**
 * DOR-5728: a spin-off waiting on one card reports once, however often the card re-announces,
 * and a wait counts as reported only once its report went. Driven through a real projector's
 * blocked announces, the real wait key and a real report outbox.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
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
  type RawSessionEvent,
} from '../../../session/session-state-projector.js';
import { HandoffOutboxStore } from '../../../rooms/handoff/outbox/handoff-outbox-store.js';
import { ChatReportBack, type ChatReportBackDeps } from '../chat-report-back.js';
import { waitReporter } from '../report-back/wait-asks.js';

const AT = '2026-12-19T12:00:00.000Z';
const PATH = '/agents/river';
let home: string | undefined;
const handles: Db[] = [];
const offs: Array<() => void> = [];

afterEach(() => {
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
    later: () => {},
    now: () => Date.parse(AT),
  };
  const reportBack = new ChatReportBack(deps);
  const report = waitReporter(
    reportBack,
    () => projector.openAskIds(),
    () => undefined
  );
  const waits: Promise<boolean>[] = [];
  // The wiring's two triggers: a move to `blocked`, and a card opening.
  offs.push(
    onProjectorStatusChange(({ sessionId, status }) => {
      if (sessionId === 'child' && status.lifecycle === 'blocked') waits.push(report(sessionId));
    }),
    onProjectorInteractionChange((change) => {
      if (change.sessionId === 'child' && change.type === 'pending')
        waits.push(report(change.sessionId));
    })
  );
  /** Feed events, letting every wait each one starts finish before the next. */
  async function feed(...events: object[]): Promise<void> {
    for (const event of events) {
      projector.ingest(event as RawSessionEvent);
      await Promise.all(waits.splice(0));
    }
  }
  /** Feed events at once, so each wait is still reporting when the next event lands. */
  async function together(...events: object[]): Promise<void> {
    for (const event of events) projector.ingest(event as RawSessionEvent);
    await Promise.all(waits.splice(0));
  }
  return { db, deps, send, projector, feed, together };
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

it('sends one report for an open ask through every blocked announce, and again after a new one', async () => {
  const { send, feed } = world();
  await feed({ type: 'turn_start' }, ask('ask-1'));
  // A background job starting re-announces `blocked` while the same ask stays open.
  await feed({ type: 'subagent_update', taskId: 'job-1', status: 'running', description: 'CI' });
  expect(send).toHaveBeenCalledOnce();
  await feed({ type: 'interaction_resolved', id: 'ask-1' }, ask('ask-2'));
  expect(send).toHaveBeenCalledTimes(2);
});

it('delivers a card on the next look when its first report could not be sent', async () => {
  const { db, send, feed } = world();
  const states = () =>
    db
      .select()
      .from(roomReportOutbox)
      .all()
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

it('reports a card that opens beside one already reported, even when it sorts older', async () => {
  const { send, feed } = world();
  await feed({ type: 'turn_start' }, hold('card-1'));
  // The chat already waits, so this question moves no lifecycle. It also says it started
  // before the held call, so it sorts first.
  await feed({ ...ask('ask-1'), startedAt: Date.now() - 60_000 });
  expect(send).toHaveBeenCalledTimes(2);
});

it('reports a second held card that opens while the chat already waits', async () => {
  const { send, feed } = world();
  await feed({ type: 'turn_start' }, hold('card-1'), hold('card-2'));
  expect(send).toHaveBeenCalledTimes(2);
});

it('reports a card that opens while another is still being reported', async () => {
  const { send, together } = world();
  await together({ type: 'turn_start' }, hold('card-1'), {
    ...ask('ask-1'),
    startedAt: Date.now() - 60_000,
  });
  expect(send).toHaveBeenCalledTimes(2);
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

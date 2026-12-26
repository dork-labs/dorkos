/**
 * A spin-off with a real projector and a real report outbox, for the tests of when its waits on the
 * person reach its parent.
 *
 * @module services/conversations/chat-messages/report-back/__tests__/report-world
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, vi, type Mock } from 'vitest';
import {
  agents,
  createDb,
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
} from '../../../../session/session-state-projector.js';
import type { SessionStatus } from '@dorkos/shared/session-stream';
import { HandoffOutboxStore } from '../../../../rooms/handoff/outbox/handoff-outbox-store.js';
import { ChatReportBack, type ChatReportBackDeps } from '../../chat-report-back.js';
import { waitReporter } from '../wait-asks.js';
import { LATER_WAIT_MS } from '../wait-reports.js';

const AT = '2026-12-19T12:00:00.000Z';
const PATH = '/agents/river';
let home: string | undefined;
const handles: Db[] = [];
const offs: Array<() => void> = [];

/** Give each test a fixed clock and its own database, cleaned up after. */
export function useReportHome(): void {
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
}

export function openDb(): Db {
  home ??= mkdtempSync(join(tmpdir(), 'report-one-card-'));
  const db = createDb(join(home, 'reports.sqlite'));
  handles.push(db);
  runMigrations(db);
  return db;
}

/** What {@link world} hands a test. */
export interface ReportWorld {
  db: Db;
  deps: ChatReportBackDeps;
  send: Mock;
  projector: SessionStateProjector;
  feed: (...events: object[]) => Promise<void>;
  together: (...events: object[]) => Promise<void>;
  cards: Map<string, boolean>;
  pass: (ms: number) => Promise<void>;
  reportBack: ChatReportBack;
}

/** A spin-off "child" of "parent", watched the way the wiring watches it. */
export function world(): ReportWorld {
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

export const hold = (approvalId: string) => ({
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
export const pollCycle = (approvalId: string) => [
  { type: 'turn_start' },
  hold(approvalId),
  { type: 'turn_end' },
];

export const ask = (id: string) => ({
  type: 'approval_required',
  id,
  startedAt: Date.now(),
  remainingMs: 600_000,
  toolName: 'Bash',
  input: '{}',
  hasSuggestions: false,
});

/** One turn whose first card was reported and answered, and whose second waits for its look. */
export async function secondCardWaiting(w: ReportWorld): Promise<void> {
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

/** The server stops and starts again: report-back as the next boot has it, and its due looks. */
export async function restarted(w: ReportWorld, boot: Partial<ChatReportBackDeps> = {}) {
  w.reportBack.stop();
  const before = w.send.mock.calls.length;
  const looks: Array<() => void> = [];
  const outbox = new HandoffOutboxStore(openDb());
  const after = new ChatReportBack({
    ...w.deps,
    outbox,
    history: async () => [
      { id: 'm1', role: 'assistant', content: 'All done.', timestamp: new Date().toISOString() },
    ],
    later: (_ms, run) => void looks.push(run),
    ...boot,
  });
  await after.recoverPending();
  expect(w.send).toHaveBeenCalledTimes(before);
  const idle = { ...w.projector.getStatus(), lifecycle: 'idle' } as SessionStatus;
  return {
    outbox,
    asks: (id: string) => after.onWaiting('child', { key: `child:ask:${id}`, what: 'x', card: id }),
    ends: () => after.onTurnEnd('child', idle, { to: Date.now() }),
    async twoMinutes() {
      vi.setSystemTime(Date.now() + LATER_WAIT_MS);
      for (const look of looks.splice(0)) look();
      await w.pass(0);
    },
    /** What the parent was sent since the restart. */
    heard: () => w.send.mock.calls.slice(before).map((call) => call[1].summary),
  };
}

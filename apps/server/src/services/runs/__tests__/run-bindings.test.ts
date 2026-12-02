/**
 * Linking a loopback turn binding to its run (spec `computer-side-starts-alone`
 * §5.1, C10-2; Security's B1 to B3). A binding links only to the chat's one
 * live run, of its agent, that started before the binding began to open;
 * anything else links nothing, and a link is never moved.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sql, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { RunFact, RunStatus } from '@dorkos/shared/turn-port';
import { logger } from '../../../lib/logger.js';
import { createRunBindings, linkingFactsSink, type RunBindings } from '../run-bindings.js';
import { RunStore, type TurnRun } from '../run-store.js';

const CHAT = 'chat-demo-1';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const OTHER_AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WC';
const EPOCH = '01BOOTEPOCH000000000000000';
const STARTED = Date.parse('2026-11-24T12:00:00.000Z');

let db: Db;
let store: RunStore;
let bindings: RunBindings;

/** A run of `CHAT` put straight into `status`, started at `startedAt`. */
function runIn(status: RunStatus, opts: { agentId?: string; startedAt?: number } = {}): TurnRun {
  const run = store.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({
      status,
      agentId: opts.agentId ?? AGENT,
      ownerEpoch: EPOCH,
      leaseUntil: STARTED + 60 * 60_000,
      startedAt: new Date(opts.startedAt ?? STARTED).toISOString(),
    })
    .where(eq(turnRuns.id, run.id))
    .run();
  return store.get(run.id)!;
}

/** The `bound` fact a turn reports when its binding opens. */
function bound(bindingId: string, openedAt = STARTED + 1_000): Extract<RunFact, { kind: 'bound' }> {
  return { kind: 'bound', sessionId: CHAT, agentId: AGENT, turnBindingId: bindingId, openedAt };
}

beforeEach(() => {
  db = createTestDb();
  store = new RunStore(db, { epoch: EPOCH, now: () => STARTED + 2_000 });
  bindings = createRunBindings(db, store);
});

describe('a binding links to its chat’s one live run', () => {
  it('links, and reads the run back', () => {
    const run = runIn('running');
    expect(bindings.link(bound('binding-a'))).toBe(true);
    expect(bindings.runOf('binding-a')?.id).toBe(run.id);
  });

  it('lets one run hold several bindings (a relaunch, a folded turn of the runtime)', () => {
    const run = runIn('running');
    bindings.link(bound('binding-a'));
    bindings.link(bound('binding-b'));
    expect(bindings.runOf('binding-b')?.id).toBe(run.id);
  });

  it('links a run that records no agent: the dispatcher launched it (first-run DorkBot)', () => {
    const run = runIn('running');
    db.update(turnRuns).set({ agentId: null }).where(eq(turnRuns.id, run.id)).run();
    expect(bindings.link(bound('binding-a'))).toBe(true);
    expect(bindings.runOf('binding-a')?.id).toBe(run.id);
  });

  it('never links to a run that records no agent in another chat', () => {
    const other = store.create({
      chatKey: 'chat-other-9',
      status: 'queued',
      openedBy: 'caller',
      origin: null,
    });
    db.update(turnRuns)
      .set({
        status: 'running',
        agentId: null,
        ownerEpoch: EPOCH,
        leaseUntil: STARTED + 60 * 60_000,
        startedAt: new Date(STARTED).toISOString(),
      })
      .where(eq(turnRuns.id, other.id))
      .run();
    expect(bindings.link(bound('binding-a'))).toBe(false);
    expect(bindings.runOf('binding-a')).toBeUndefined();
  });

  it('arrives through the run record’s facts sink', () => {
    const run = runIn('started');
    linkingFactsSink(db, store).report(bound('binding-a'));
    expect(bindings.runOf('binding-a')?.id).toBe(run.id);
  });
});

describe('anything less than certain links nothing (B1, B2)', () => {
  it('with no live run', () => {
    runIn('ended');
    expect(bindings.link(bound('binding-a'))).toBe(false);
    expect(bindings.runOf('binding-a')).toBeUndefined();
  });

  it('with two live runs, never picking the newest', () => {
    db.run(sql`DROP INDEX turn_runs_one_live_per_chat`);
    runIn('running');
    runIn('running');
    expect(bindings.link(bound('binding-a'))).toBe(false);
  });

  it('with another agent’s run', () => {
    runIn('running', { agentId: OTHER_AGENT });
    expect(bindings.link(bound('binding-a'))).toBe(false);
  });

  it('with a run that started after the binding began to open', () => {
    runIn('running', { startedAt: STARTED + 5_000 });
    expect(bindings.link(bound('binding-a', STARTED + 1_000))).toBe(false);
  });

  it('with a run whose owner is gone (another boot’s, its lease past)', () => {
    const run = runIn('running');
    db.update(turnRuns)
      .set({ ownerEpoch: '01BOOTEPOCH0000000000000OLD', leaseUntil: STARTED })
      .where(eq(turnRuns.id, run.id))
      .run();
    expect(bindings.link(bound('binding-a'))).toBe(false);
    expect(store.get(run.id)?.status).not.toBe('running');
  });

  it('with a run still starting', () => {
    runIn('starting');
    expect(bindings.link(bound('binding-a'))).toBe(false);
  });

  it('logs only the binding and why', () => {
    const warn = vi.spyOn(logger, 'warn');
    bindings.link(bound('binding-a'));
    expect(warn).toHaveBeenCalledWith('[runs] a tool binding was left unlinked', {
      bindingId: 'binding-a',
      why: 'no live run',
    });
    warn.mockRestore();
  });
});

describe('a link is written once and never moves (B3)', () => {
  it('refuses a second link of the same binding, even to the same run', () => {
    runIn('running');
    expect(bindings.link(bound('binding-a'))).toBe(true);
    expect(bindings.link(bound('binding-a'))).toBe(false);
  });

  it('keeps an ended run’s binding on that run when the next run starts', () => {
    const first = runIn('running');
    bindings.link(bound('binding-a'));
    db.update(turnRuns).set({ status: 'ended' }).where(eq(turnRuns.id, first.id)).run();
    runIn('running');
    expect(bindings.link(bound('binding-a'))).toBe(false);
    expect(bindings.runOf('binding-a')).toMatchObject({ id: first.id, status: 'ended' });
  });
});

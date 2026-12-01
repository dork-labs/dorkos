/**
 * Whether a turn waits on a person, told to its run (DOR-5602, spec
 * `turns-survive-restarts` §7.3): raised by every kind of wait the projector
 * folds, and cleared on every way a wait ends, its cap included.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunFact } from '@dorkos/shared/turn-port';
import { PERSON_WAIT_RECHECK_MS, watchPersonWaits } from '../message-dispatcher/person-wait.js';
import {
  CAPABILITY_HOLD_PAUSE_GRACE_MS,
  disposeProjector,
  getOrCreateProjector,
  type RawSessionEvent,
  type SessionStateProjector,
} from '../session-state-projector.js';
import { setTurnFactsSink, type DispatcherRunFeed } from '../turn-port/facts.js';

const RUN = '01RUNPERSONWAITAAAAAAAAAAA';
const CWD = '/demo/agents/beta';

let told: string[];
let projector: SessionStateProjector;
let sessionId: string;

/** Feed the projector one event, as a turn's stream would. */
function say(event: Record<string, unknown>): void {
  projector.ingest(event as unknown as RawSessionEvent);
}

beforeEach(() => {
  told = [];
  setTurnFactsSink({
    report: (fact: RunFact) => told.push(fact.kind),
    dispatcher: {} as DispatcherRunFeed,
  });
  sessionId = crypto.randomUUID();
  projector = getOrCreateProjector(sessionId, CWD);
  say({ type: 'turn_start', userMessage: 'tidy the inbox' });
});

afterEach(() => {
  setTurnFactsSink(undefined);
  disposeProjector(sessionId);
  vi.useRealTimers();
});

describe('a turn waiting on a person', () => {
  it('a tool approval raises it, and answering it clears it', () => {
    const stop = watchPersonWaits(RUN, projector);
    expect(told).toEqual([]);
    say({
      type: 'approval_required',
      id: 'tc-ls',
      toolName: 'Bash',
      input: '{"command":"ls"}',
      startedAt: Date.now(),
      remainingMs: 600_000,
      hasSuggestions: false,
    });
    expect(told).toEqual(['waiting_on_person']);
    projector.resolveInteraction('tc-ls', 'approved');
    expect(told).toEqual(['waiting_on_person', 'resumed_from_person']);
    stop();
    expect(told).toHaveLength(2);
  });

  it('a question raises it, and a cancelled one clears it', () => {
    const stop = watchPersonWaits(RUN, projector);
    say({
      type: 'question_prompt',
      id: 'tc-question',
      startedAt: Date.now(),
      remainingMs: 600_000,
      questions: [{ question: 'Which sort?', header: 'Sort', options: [] }],
    });
    expect(told).toEqual(['waiting_on_person']);
    projector.resolveInteraction('tc-question', 'cancelled');
    expect(told).toEqual(['waiting_on_person', 'resumed_from_person']);
    stop();
  });

  it('a capability hold raises it, and its decision clears it', () => {
    const stop = watchPersonWaits(RUN, projector);
    say({
      type: 'capability_approval_required',
      startedAt: Date.now(),
      capMs: 10 * 60_000,
      approval: { approvalId: 'approval-send', capabilityId: 'connectors.execute_write' },
    });
    expect(told).toEqual(['waiting_on_person']);
    say({ type: 'capability_approval_resolved', approvalId: 'approval-send', outcome: 'granted' });
    expect(told).toEqual(['waiting_on_person', 'resumed_from_person']);
    stop();
  });

  it('a capability hold past its cap clears it with nothing new said', () => {
    vi.useFakeTimers();
    const capMs = 60_000;
    const stop = watchPersonWaits(RUN, projector);
    say({
      type: 'capability_approval_required',
      startedAt: Date.now(),
      capMs,
      approval: { approvalId: 'approval-cap', capabilityId: 'connectors.execute_write' },
    });
    expect(told).toEqual(['waiting_on_person']);
    vi.advanceTimersByTime(capMs + CAPABILITY_HOLD_PAUSE_GRACE_MS + PERSON_WAIT_RECHECK_MS);
    expect(told).toEqual(['waiting_on_person', 'resumed_from_person']);
    stop();
    expect(told).toHaveLength(2);
  });

  it('the turn ending while it waits clears it, through the stop', () => {
    const stop = watchPersonWaits(RUN, projector);
    say({
      type: 'approval_required',
      id: 'tc-rm',
      toolName: 'Bash',
      input: '{"command":"rm old.log"}',
      startedAt: Date.now(),
      remainingMs: 600_000,
      hasSuggestions: false,
    });
    stop();
    expect(told).toEqual(['waiting_on_person', 'resumed_from_person']);
  });

  it('a turn that never waits tells the run nothing', () => {
    const stop = watchPersonWaits(RUN, projector);
    say({ type: 'text_delta', text: 'done' });
    say({ type: 'turn_end' });
    stop();
    expect(told).toEqual([]);
  });

  it("another chat's wait is not this turn's", () => {
    const stop = watchPersonWaits(RUN, projector);
    const otherId = crypto.randomUUID();
    const other = getOrCreateProjector(otherId, CWD);
    other.ingest({ type: 'turn_start', userMessage: 'elsewhere' } as unknown as RawSessionEvent);
    other.ingest({
      type: 'approval_required',
      id: 'tc-other',
      toolName: 'Bash',
      input: '{}',
      startedAt: Date.now(),
      remainingMs: 600_000,
      hasSuggestions: false,
    } as unknown as RawSessionEvent);
    expect(told).toEqual([]);
    stop();
    disposeProjector(otherId);
  });
});

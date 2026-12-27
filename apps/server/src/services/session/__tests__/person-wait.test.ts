/**
 * Whether a turn waits on a person, told to its run (DOR-5602, spec
 * `turns-survive-restarts` §7.3): raised by every kind of wait the projector
 * folds, and cleared on every way a wait ends, its cap included.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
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
    const stop = watchPersonWaits(RUN, sessionId);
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
    const stop = watchPersonWaits(RUN, sessionId);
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
    const stop = watchPersonWaits(RUN, sessionId);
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
    const stop = watchPersonWaits(RUN, sessionId);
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
    const stop = watchPersonWaits(RUN, sessionId);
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
    const stop = watchPersonWaits(RUN, sessionId);
    say({ type: 'text_delta', text: 'done' });
    say({ type: 'turn_end' });
    stop();
    expect(told).toEqual([]);
  });

  it("another chat's wait is not this turn's", () => {
    const stop = watchPersonWaits(RUN, sessionId);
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
  it('a projector dropped and built again mid-turn is read as it is now', () => {
    const stop = watchPersonWaits(RUN, sessionId);
    say({
      type: 'approval_required',
      id: 'tc-before-drop',
      toolName: 'Bash',
      input: '{}',
      startedAt: Date.now(),
      remainingMs: 600_000,
      hasSuggestions: false,
    });
    expect(told).toEqual(['waiting_on_person']);
    disposeProjector(sessionId);
    projector = getOrCreateProjector(sessionId, CWD);
    say({ type: 'turn_start', userMessage: 'tidy the inbox' });
    say({ type: 'text_delta', text: 'carrying on' });
    expect(told).toEqual(['waiting_on_person', 'resumed_from_person']);
    stop();
  });
});

/** Every non-test source file under `services/`, relative to it. */
function serviceSources(): string[] {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== '__tests__') walk(path);
      } else if (/\.ts$/u.test(entry.name) && !entry.name.endsWith('.test.ts')) {
        out.push(relative(root, path));
      }
    }
  };
  walk(root);
  return out.map((file) => file.split('\\').join('/'));
}

describe('every start of a turn that has a run starts the watcher (census)', () => {
  // Where a run's `started` fact is sent, and the file whose start of that turn starts the watcher.
  const STARTS: Record<string, string> = {
    'session/message-dispatcher/command-intent-run.ts':
      'session/message-dispatcher/command-intent-run.ts',
    'session/message-dispatcher/run-turn.ts': 'session/message-dispatcher/launch.ts',
    'session/runtime-turns/runtime-turn.ts': 'session/runtime-turns/runtime-turn.ts',
  };
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const read = (file: string): string => readFileSync(join(root, file), 'utf8');

  it('names every file that sends a started fact, and each starts the watcher', () => {
    const senders = serviceSources().filter((file) =>
      /report(?:Run|Start)\(\{\s*kind: 'started'/u.test(read(file))
    );
    expect(senders.sort()).toEqual(Object.keys(STARTS).sort());
    for (const watcher of Object.values(STARTS)) {
      expect(read(watcher), watcher).toMatch(/watchPersonWaits\(/u);
    }
  });

  it("the dispatcher's started fact is sent only from its launch", () => {
    const callers = serviceSources().filter((file) => /\brecordTurnStart\(plan,/u.test(read(file)));
    expect(callers).toEqual(['session/message-dispatcher/launch.ts']);
  });
});

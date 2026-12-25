/**
 * The turn start's cases (spec `space-computer-contract` §5.2, step W15): a
 * start after its rules copy is accepted, and the computer gets exactly the
 * start the home sent (N1); a repeated start is `already_held`, so one turn
 * runs (D1); a start with no valid copy, none yet or one whose life ended, is
 * `rules_missing` and starts nothing; and a home that did not agree
 * `turn.start.run` sends nothing.
 *
 * The computer here is the suite's fake one (W20 brings the computer entry's):
 * its copies are W10's `ComputerRules`, which check a copy's life, run and
 * version.
 *
 * @module test-utils/wire-cases/turns
 */
import { expect } from 'vitest';
import { SESSION_RELAY_FEATURES } from '@dorkos/shared/session-relay';
import type { WireCase, WireEnds, WireStart } from '../wire-conformance.js';
import { TURN_CONTROL_CASES } from './turn-controls.js';

const RUN = '01KJXYKJYW4N8QGQ5W4GB6YT01';

/** Both ends keep rules copies and speak the whole start. */
const TURNS: WireStart = {
  computer: [...SESSION_RELAY_FEATURES],
  home: ['computer.status', 'computer.status.runs', 'rules.copy', 'turn.start', 'turn.start.run'],
  rules: true,
};

/** Start both ends and let the first status land. */
async function started(runner: Parameters<WireCase['run']>[0], start: Partial<WireStart> = {}) {
  const ends = await runner.start({ ...TURNS, ...start });
  await ends.settle();
  if (!ends.rules) throw new Error('The case started no rules copies');
  return { ends, rules: ends.rules };
}

/** Run one send to its answer. */
async function answered<T>(ends: WireEnds, send: Promise<T>): Promise<T> {
  await ends.settle();
  return send;
}

/** The computer's answer to a start, as the home's lane checked it. */
const answeredWith = (body: unknown) => ({ ok: true, body });

/** W15's start over the wire. */
const START_CASES: readonly WireCase[] = [
  {
    name: 'W15: a start after its copy is accepted, and the computer gets exactly what the home sent',
    async run(runner) {
      const { ends, rules } = await started(runner);
      expect(ends.home.agreed()).toEqual(expect.arrayContaining(['turn.start', 'turn.start.run']));
      await answered(ends, rules.put(RUN));
      const start = await answered(ends, rules.start(RUN));
      expect(start.answer).toEqual(answeredWith({ accepted: true }));
      expect(rules.started()).toEqual([start.sent]);
    },
  },
  {
    name: 'W15: a repeated start is already held, so one turn runs',
    async run(runner) {
      const { ends, rules } = await started(runner);
      await answered(ends, rules.put(RUN));
      await answered(ends, rules.start(RUN));
      const again = await answered(ends, rules.start(RUN));
      expect(again.answer).toEqual(answeredWith({ refused: 'already_held' }));
      // Even once its copy is dropped, the run is still held: never started twice.
      await answered(ends, rules.drop(RUN));
      const late = await answered(ends, rules.start(RUN));
      expect(late.answer).toEqual(answeredWith({ refused: 'already_held' }));
      expect(rules.started()).toHaveLength(1);
    },
  },
  {
    name: 'W15: no valid copy, no start: rules_missing, and the copy sent first lets it start',
    async run(runner) {
      let now = Date.parse('2026-12-01T10:00:00.000Z');
      const { ends, rules } = await started(runner, { now: () => now });
      const none = await answered(ends, rules.start(RUN));
      expect(none.answer).toEqual(answeredWith({ refused: 'rules_missing' }));
      // A copy whose life ended on the computer's clock is no copy.
      await answered(ends, rules.put(RUN, { lifeMs: 1_000 }));
      now += 1_000;
      const expired = await answered(ends, rules.start(RUN));
      expect(expired.answer).toEqual(answeredWith({ refused: 'rules_missing' }));
      expect(rules.started()).toEqual([]);
      await answered(ends, rules.put(RUN));
      const fresh = await answered(ends, rules.start(RUN));
      expect(fresh.answer).toEqual(answeredWith({ accepted: true }));
    },
  },
  {
    name: 'W15: a home that did not agree turn.start.run sends no start',
    async run(runner) {
      const { ends, rules } = await started(runner, {
        home: ['computer.status', 'computer.status.runs', 'rules.copy', 'turn.start'],
      });
      await answered(ends, rules.put(RUN));
      const start = await answered(ends, rules.start(RUN));
      expect(start.answer).toEqual({
        ok: false,
        error: expect.objectContaining({ code: 'needs_update', feature: 'turn.start.run' }),
      });
      expect(rules.started()).toEqual([]);
    },
  },
];

/** The turn's cases: W15's start, then W16's stop, answer and chats' end. */
export const TURN_CASES: readonly WireCase[] = [...START_CASES, ...TURN_CONTROL_CASES];

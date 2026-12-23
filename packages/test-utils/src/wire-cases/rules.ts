/**
 * The rules copy's cases (spec `space-computer-contract` §5.6, step W10): a
 * put acknowledged with its version, renewed by a status answer, ended by a
 * drop, ended by its own life on the computer's clock; and refused, with
 * nothing kept, when another key signed it, when it names another computer,
 * and when it is over the 12 KiB cap, at the home and at the computer. The
 * turn start that follows a copy (W15, `turns.ts`) runs with them.
 *
 * @module test-utils/wire-cases/rules
 */
import { expect } from 'vitest';
import { SESSION_RELAY_FEATURES } from '@dorkos/shared/session-relay';
import type { RelayCall } from '@dorkos/shared/session-relay-agent-computer';
import { WIRE_BOOT } from '../wire-fakes.js';
import { wireBootKey, type WireCase, type WireEnds, type WireStart } from '../wire-conformance.js';
import { TURN_CASES } from './turns.js';

const RUN = '01KJXYKJYW4N8QGQ5W4GB6YR01';

/** Both ends report and keep rules copies. */
const RULES: WireStart = {
  computer: [...SESSION_RELAY_FEATURES],
  home: ['computer.status', 'computer.status.runs', 'rules.copy'],
  rules: true,
};

/** A clock a case moves by hand, for both ends. */
function handClock() {
  let now = Date.parse('2026-12-01T10:00:00.000Z');
  return {
    now: () => now,
    pass: (ms: number) => {
      now += ms;
    },
  };
}

/** One status from the case's boot, as the computer sends one (made on use: the suite imports this file). */
const status = (): RelayCall => ({
  op: 'computer.status',
  runs: {
    bootId: WIRE_BOOT,
    bootKey: wireBootKey(WIRE_BOOT),
    held: [],
    owed: [],
    owedMore: false,
    chats: [],
    facts: [],
    factsMore: false,
    asks: [],
    runtimes: [{ type: 'test' }],
    outboxFull: false,
  },
});

/** The rules view of ends that keep copies. */
const rulesOf = (ends: WireEnds) => {
  if (!ends.rules) throw new Error('The case started no rules copies');
  return ends.rules;
};

/** Start both ends and let the first status land. */
async function started(runner: Parameters<WireCase['run']>[0], start: Partial<WireStart> = {}) {
  const ends = await runner.start({ ...RULES, ...start });
  await ends.settle();
  return { ends, rules: rulesOf(ends) };
}

/** Run one send to its answer. */
async function answered<T>(ends: WireEnds, send: Promise<T>): Promise<T> {
  await ends.settle();
  return send;
}

/** A refusal the computer answered, by its message. */
const refusedAs = (status: number, message: RegExp) => ({
  ok: false,
  error: expect.objectContaining({ status, message: expect.stringMatching(message) }),
});

/** W10's copy over the wire. */
export const RULES_CASES: readonly WireCase[] = [
  {
    name: 'W10: a put is acknowledged with its version and held; without rules.copy it is refused by name',
    async run(runner) {
      const { ends, rules } = await started(runner);
      expect(ends.home.agreed()).toContain('rules.copy');
      expect(rules.holds(RUN)).toBe(false);
      await expect(answered(ends, rules.put(RUN))).resolves.toEqual({ ok: true, version: 1 });
      expect(rules.holds(RUN)).toBe(true);
      // Told the run started, the computer keeps the copy it already holds.
      rules.bind(RUN);
      expect(rules.holds(RUN)).toBe(true);

      const old = await started(runner, { home: ['computer.status', 'computer.status.runs'] });
      await expect(answered(old.ends, old.rules.put(RUN))).resolves.toEqual({
        ok: false,
        error: expect.objectContaining({ code: 'needs_update', feature: 'rules.copy' }),
      });
      expect(old.rules.holds(RUN)).toBe(false);
    },
  },
  {
    name: 'W10: a status answer renews the copy at a higher version, so it outlives its first life',
    async run(runner) {
      const clock = handClock();
      const { ends, rules } = await started(runner, { now: clock.now });
      await answered(ends, rules.put(RUN, { lifeMs: 60_000 }));
      clock.pass(50_000);
      await expect(answered(ends, ends.computer.call(status()))).resolves.toMatchObject({
        ok: true,
        body: { renewals: [expect.objectContaining({ runId: RUN })] },
      });
      // Past the first copy's 60 seconds, the renewal's 5 minutes hold it.
      clock.pass(20_000);
      expect(rules.holds(RUN)).toBe(true);
      // A renewal is a new version: the first copy's version is now below the floor.
      await expect(answered(ends, rules.send({ runId: RUN, version: 1 }))).resolves.toEqual(
        refusedAs(409, /newer/)
      );
      clock.pass(280_000);
      expect(rules.holds(RUN)).toBe(false);
    },
  },
  {
    name: 'W10: a dropped copy is gone, and only a higher version brings one back',
    async run(runner) {
      const { ends, rules } = await started(runner);
      rules.bind(RUN);
      await answered(ends, rules.put(RUN));
      await expect(answered(ends, rules.drop(RUN))).resolves.toEqual({ ok: true });
      expect(rules.holds(RUN)).toBe(false);
      await expect(answered(ends, rules.send({ runId: RUN, version: 1 }))).resolves.toEqual(
        refusedAs(409, /newer/)
      );
      expect(rules.holds(RUN)).toBe(false);
      await expect(answered(ends, rules.send({ runId: RUN, version: 2 }))).resolves.toEqual({
        ok: true,
        version: 2,
      });
      expect(rules.holds(RUN)).toBe(true);
    },
  },
  {
    name: 'W10: a copy ends with its life on the computer’s own clock',
    async run(runner) {
      const clock = handClock();
      const { ends, rules } = await started(runner, { now: clock.now });
      await answered(ends, rules.put(RUN, { lifeMs: 1_000 }));
      clock.pass(999);
      expect(rules.holds(RUN)).toBe(true);
      clock.pass(1);
      expect(rules.holds(RUN)).toBe(false);
    },
  },
  {
    name: 'W10: a copy signed with a key the computer never pinned is refused, and nothing is kept',
    async run(runner) {
      const { ends, rules } = await started(runner);
      await expect(
        answered(ends, rules.send({ runId: RUN, version: 1, stranger: true }))
      ).resolves.toEqual(refusedAs(403, /not signed by the home/));
      expect(rules.holds(RUN)).toBe(false);
      // The same copy signed by the home is taken: only the signature was wrong.
      await expect(answered(ends, rules.send({ runId: RUN, version: 1 }))).resolves.toEqual({
        ok: true,
        version: 1,
      });
    },
  },
  {
    name: 'W10: a copy the home signed for another computer is refused, and nothing is kept',
    async run(runner) {
      const { ends, rules } = await started(runner);
      await expect(
        answered(ends, rules.send({ runId: RUN, version: 1, computerId: 'computer-2' }))
      ).resolves.toEqual(refusedAs(403, /another computer/));
      expect(rules.holds(RUN)).toBe(false);
    },
  },
  {
    name: 'W10: a copy over 12 KiB is refused at both ends, never cut short',
    async run(runner) {
      const { ends, rules } = await started(runner);
      // The home's signer refuses it out loud, and nothing goes out.
      await expect(answered(ends, rules.put(RUN, { oversize: true }))).resolves.toEqual({
        ok: false,
        reason: 'too_large',
      });
      expect(rules.holds(RUN)).toBe(false);
      // Forced past the home's checks, it is a frame the computer cannot read:
      // it keeps none of it and closes the connection, as on any such frame.
      expect(ends.computer.connected()).toBe(true);
      const forced = await answered(ends, rules.send({ runId: RUN, version: 1, oversize: true }));
      expect(forced).toMatchObject({ ok: false, error: { status: 503 } });
      expect(ends.computer.connected()).toBe(false);
      expect(rules.holds(RUN)).toBe(false);
    },
  },
  ...TURN_CASES,
];

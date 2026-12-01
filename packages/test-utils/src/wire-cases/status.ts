/**
 * The status's cases (spec `space-computer-contract` §4.5, §4.8 and §5.9, step
 * W7): presence as a lease (P1), a status applied once, a held call never
 * delaying a status, the in-flight cap held per computer across a redial and a
 * home restart, protocol refusals counted apart from policy ones, calls
 * admitted in the order they arrived, and `cancel`; and a run of refusals a
 * computer met, reported under its own feature (step W6).
 *
 * @module test-utils/wire-cases/status
 */
import { expect } from 'vitest';
import { SESSION_RELAY_FEATURES, type RelayError } from '@dorkos/shared/session-relay';
import type { RelayCall } from '@dorkos/shared/session-relay-agent-computer';
import { AGENT_COMPUTER_MAX_INFLIGHT_CALLS } from '@dorkos/shared/wire/limits';
import type { ComputerStatusRuns } from '@dorkos/shared/wire/status';
import {
  WIRE_BOOT,
  WIRE_COMPUTER_ID,
  wireBootKey,
  type WireCase,
  type WireStart,
} from '../wire-conformance.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YM9J';
const SESSION = '3f1c2b7a-8d4e-4f6a-9b0c-1d2e3f4a5b6c';
const MAX = AGENT_COMPUTER_MAX_INFLIGHT_CALLS;

/** Status ids, each made after the one before. */
const STATUS_1 = '01KJXYKJYW4N8QGQ5W4GB6YS01';
const STATUS_2 = '01KJXYKJYW4N8QGQ5W4GB6YS02';
const STATUS_3 = '01KJXYKJYW4N8QGQ5W4GB6YS03';

/** One `tools.call`, told apart from others by its input. */
const toolCall = (n: number): RelayCall => ({
  op: 'tools.call',
  agentId: AGENT,
  sessionId: SESSION,
  tool: 'mesh_list',
  input: { n },
});

/** A status from `bootId` naming one runtime. */
const status = (runtime: string, bootId = WIRE_BOOT): RelayCall => {
  const runs: ComputerStatusRuns = {
    bootId,
    bootKey: wireBootKey(bootId),
    held: [],
    owed: [],
    owedMore: false,
    chats: [],
    facts: [],
    factsMore: false,
    asks: [],
    runtimes: [{ type: runtime }],
    outboxFull: false,
  };
  return { op: 'computer.status', runs };
};

/** Both ends report runs, call tools and give calls up. */
const REPORTS: WireStart = {
  computer: [
    ...SESSION_RELAY_FEATURES,
    'computer.status',
    'computer.status.runs',
    'tools.list',
    'tools.call',
    'call.cancel',
  ],
  home: ['computer.status', 'computer.status.runs', 'tools.list', 'tools.call', 'call.cancel'],
};

const LIST: RelayCall = { op: 'tools.list', agentId: AGENT, sessionId: SESSION };

/** A clock a case moves by hand: both of the home's clocks, in milliseconds. */
function handClock(start = Date.parse('2026-12-01T10:00:00.000Z')) {
  let now = start;
  return {
    now: () => now,
    pass: (ms: number) => {
      now += ms;
    },
    iso: (at = now) => new Date(at).toISOString(),
  };
}

/** The refusal a call past the cap gets. */
const RATE_LIMITED = expect.objectContaining({ status: 429, code: 'rate_limited' });

/** A policy refusal, as a home's own checks give one. */
const NOT_ALLOWED: RelayError = { status: 403, code: 'forbidden', message: 'Not allowed.' };

/** P1, the status applied once, and the channel limits. */
export const STATUS_CASES: readonly WireCase[] = [
  {
    name: 'P1: a computer present, then silent, is away after 90 seconds; lastSeenAt is when it was last heard',
    async run(runner) {
      const clock = handClock();
      const ends = await runner.start({ ...REPORTS, now: clock.now });
      await ends.settle();
      const { state, records } = ends.home;
      const first = clock.iso();
      expect(state.present(WIRE_COMPUTER_ID)).toBe(true);
      expect(state.lastHeardAt(WIRE_COMPUTER_ID)).toBe(first);
      expect(records.seen).toEqual([{ computerId: WIRE_COMPUTER_ID, at: first }]);
      expect(records.hello).toEqual([
        // Its server's features, then the report's own (W6: the refusals too).
        expect.objectContaining({
          computerId: WIRE_COMPUTER_ID,
          features: [...REPORTS.computer, 'computer.status.refusals'],
        }),
      ]);

      // Heard again 30 seconds on: present, and written no more than once a minute.
      clock.pass(30_000);
      const again = ends.computer.call(status('claude-code'));
      await ends.settle();
      await expect(again).resolves.toMatchObject({ ok: true });
      const second = clock.iso();
      expect(state.lastHeardAt(WIRE_COMPUTER_ID)).toBe(second);
      expect(records.seen).toHaveLength(1);

      // Then silent: present until the lease's 90 seconds run out, away after.
      clock.pass(89_999);
      expect(state.present(WIRE_COMPUTER_ID)).toBe(true);
      clock.pass(1);
      expect(state.present(WIRE_COMPUTER_ID)).toBe(false);
      expect(state.lastHeardAt(WIRE_COMPUTER_ID)).toBe(second);
      // The connection itself is still up: presence is the lease, not the socket.
      expect(ends.home.connected()).toBe(true);
    },
  },
  {
    name: 'a status repeated after a drop is applied once; an older one never undoes a newer one',
    async run(runner) {
      const clock = handClock();
      const first = await runner.startUnchecked({ ...REPORTS, now: clock.now });
      const answer = await first.send(status('claude-code'), STATUS_1);
      // A W7 peer's answer: only the fields its features bring, and the session stays up.
      expect(answer).toEqual({ ok: true, body: { ok: true, earlierCalls: 0 } });
      const { state } = first.home;
      expect(state.latest(WIRE_COMPUTER_ID)).toEqual({
        bootId: WIRE_BOOT,
        statusId: STATUS_1,
        runtimes: ['claude-code'],
      });

      // The link drops before the computer hears the answer, so it sends the same status again.
      clock.pass(5_000);
      const second = await first.redial();
      await expect(second.send(status('codex'), STATUS_1)).resolves.toMatchObject({ ok: true });
      expect(state.latest(WIRE_COMPUTER_ID)).toMatchObject({
        statusId: STATUS_1,
        runtimes: ['claude-code'],
      });
      // Its arrival still proves the computer is there now.
      expect(state.lastHeardAt(WIRE_COMPUTER_ID)).toBe(clock.iso());
      expect(second.home.connected()).toBe(true);

      await second.send(status('codex'), STATUS_2);
      expect(state.latest(WIRE_COMPUTER_ID)).toMatchObject({ statusId: STATUS_2 });
      await second.send(status('claude-code'), STATUS_1);
      expect(state.latest(WIRE_COMPUTER_ID)).toMatchObject({
        statusId: STATUS_2,
        runtimes: ['codex'],
      });
    },
  },
  {
    name: 'a held call never delays a status, and calls past the cap wait in order on the computer',
    async run(runner) {
      const clock = handClock();
      const ends = await runner.start({ ...REPORTS, hold: ['tools.call'], now: clock.now });
      await ends.settle();
      const outcomes = Array.from({ length: MAX + 1 }, (_, i) => ends.computer.call(toolCall(i)));
      await ends.settle();
      expect(ends.home.served).toHaveLength(MAX);

      clock.pass(30_000);
      const report = ends.computer.call(status('codex'));
      // A call outside the cap is not held behind the capped ones either.
      const listed = ends.computer.call(LIST);
      await ends.settle();
      await expect(report).resolves.toMatchObject({ ok: true });
      await expect(listed).resolves.toEqual({ ok: true, body: { tools: [] } });
      expect(ends.home.state.lastHeardAt(WIRE_COMPUTER_ID)).toBe(clock.iso());
      expect(ends.home.state.latest(WIRE_COMPUTER_ID)).toMatchObject({ runtimes: ['codex'] });

      // One answer frees one place: the call that waited goes, in order.
      ends.home.release();
      await ends.settle();
      const calls = ends.home.served.filter((call) => call.op === 'tools.call');
      expect(calls.map((call) => (call as { input: unknown }).input)).toEqual(
        Array.from({ length: MAX + 1 }, (_, n) => ({ n }))
      );
      ends.home.release();
      await ends.settle();
      for (const outcome of outcomes) await expect(outcome).resolves.toMatchObject({ ok: true });
    },
  },
  {
    name: 'the in-flight cap holds per computer across a redial: the 17th call is still refused',
    async run(runner) {
      const first = await runner.startUnchecked({ ...REPORTS, hold: ['tools.call'] });
      await first.send(status('codex'), STATUS_1);
      for (let n = 0; n < MAX; n += 1) first.post(toolCall(n), `call-${n}`);
      await first.settle();
      expect(first.home.served).toHaveLength(MAX);

      const second = await first.redial();
      await expect(second.send(status('codex'), STATUS_2)).resolves.toEqual({
        ok: true,
        body: { ok: true, earlierCalls: MAX },
      });
      await expect(second.send(toolCall(MAX), 'call-late')).resolves.toEqual({
        ok: false,
        error: RATE_LIMITED,
      });
      // The calls of the dropped connection finish on the home; their places free.
      second.home.release();
      await second.settle();
      second.post(toolCall(MAX + 1), 'call-after');
      await second.settle();
      expect(second.home.served).toHaveLength(MAX + 1);
    },
  },
  {
    name: 'a home that restarts with calls held starts its count at zero, and the computer’s calls all end',
    async run(runner) {
      const ends = await runner.start({ ...REPORTS, hold: ['tools.call'] });
      await ends.settle();
      const before = Array.from({ length: MAX + 2 }, (_, i) => ends.computer.call(toolCall(i)));
      await ends.settle();
      expect(ends.home.served).toHaveLength(MAX);

      await ends.restart('home', REPORTS.home);
      await ends.settle();
      // Every call, sent or waiting, ended with the connection: none is left counted here.
      for (const outcome of before) {
        await expect(outcome).resolves.toMatchObject({ ok: false, error: { status: 503 } });
      }
      // The new home counts from zero, and so does the computer.
      const after = Array.from({ length: MAX }, (_, i) => ends.computer.call(toolCall(100 + i)));
      await ends.settle();
      expect(ends.home.served).toHaveLength(MAX);
      ends.home.release();
      await ends.settle();
      for (const outcome of after) await expect(outcome).resolves.toMatchObject({ ok: true });
    },
  },
  {
    name: 'refusals by the home’s own policy never count toward closing the connection',
    async run(runner) {
      const ends = await runner.startUnchecked({ ...REPORTS, admit: () => NOT_ALLOWED });
      await ends.send(status('codex'), STATUS_1);
      for (let n = 0; n < 40; n += 1) {
        await expect(ends.send(toolCall(n), `policy-${n}`)).resolves.toEqual({
          ok: false,
          error: NOT_ALLOWED,
        });
      }
      expect(ends.home.connected()).toBe(true);
      expect(ends.home.served).toEqual([]);
    },
  },
  {
    name: 'calls are admitted in the order they arrived, even when one is slow to admit',
    async run(runner) {
      let slow = true;
      const admit = async () => {
        // The first call's admit waits a few turns; the second's would not.
        if (slow) {
          slow = false;
          for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
        }
        return null;
      };
      const ends = await runner.startUnchecked({ ...REPORTS, admit });
      await ends.send(status('codex'), STATUS_1);
      ends.post(toolCall(1), 'first');
      ends.post(toolCall(2), 'second');
      await ends.settle();
      expect(ends.home.served).toEqual([toolCall(1), toolCall(2)]);
    },
  },
  {
    name: 'a call before the connection’s first status closes it, and nothing is served',
    async run(runner) {
      const ends = await runner.startUnchecked(REPORTS);
      await expect(ends.send(toolCall(1), 'early')).resolves.toMatchObject({ ok: false });
      expect(ends.home.connected()).toBe(false);
      expect(ends.home.served).toEqual([]);
      expect(ends.home.state.present(WIRE_COMPUTER_ID)).toBe(false);
    },
  },
  {
    name: 'cancel aborts the call’s signal on the home, and the call is still answered',
    async run(runner) {
      const ends = await runner.start({ ...REPORTS, hold: ['tools.call'] });
      await ends.settle();
      const giveUp = new AbortController();
      const outcome = ends.computer.call(toolCall(1), giveUp.signal);
      await ends.settle();
      expect(ends.home.served).toHaveLength(1);
      giveUp.abort();
      await ends.settle();
      expect(ends.home.cancelled()).toBe(1);
      ends.home.release();
      await ends.settle();
      await expect(outcome).resolves.toMatchObject({ ok: true });
    },
  },
  {
    name: 'without computer.status.runs, a bare status is answered and one with runs is refused',
    async run(runner) {
      const ends = await runner.startUnchecked({
        computer: [...SESSION_RELAY_FEATURES, 'computer.status'],
        home: ['computer.status', 'computer.status.runs'],
      });
      await expect(ends.send({ op: 'computer.status' }, STATUS_1)).resolves.toEqual({
        ok: true,
        body: { ok: true },
      });
      await expect(ends.send(status('codex'), STATUS_2)).resolves.toEqual({
        ok: false,
        error: expect.objectContaining({ code: 'needs_update', feature: 'computer.status.runs' }),
      });
      // A computer that reports no runs is present while it is connected.
      expect(ends.home.state.present(WIRE_COMPUTER_ID)).toBe(true);
      expect(ends.home.state.latest(WIRE_COMPUTER_ID)).toBeNull();
    },
  },
  {
    name: 'M1: an agent computer’s own hello names what it reports with, so it reports for real',
    async run(runner) {
      // The case names only what the server serves; the dialer adds the rest, as in production.
      const ends = await runner.start({
        ...REPORTS,
        computer: [...SESSION_RELAY_FEATURES, 'tools.call'],
      });
      await ends.settle();
      expect(ends.computer.agreed()).toEqual(
        expect.arrayContaining(['computer.status', 'computer.status.runs', 'call.cancel'])
      );
      expect(ends.home.state.present(WIRE_COMPUTER_ID)).toBe(true);
      expect(ends.home.state.latest(WIRE_COMPUTER_ID)).toMatchObject({ bootId: WIRE_BOOT });
      expect(ends.home.records.hello[0]?.features).toEqual(
        expect.arrayContaining(['computer.status', 'computer.status.runs', 'call.cancel'])
      );
    },
  },
  {
    name: 'a computer pin’s hello is today’s: it names nothing it would report with',
    async run(runner) {
      const ends = await runner.start({
        ...REPORTS,
        computer: [...SESSION_RELAY_FEATURES, 'tools.call'],
        homeRole: 'computer',
        pinRole: 'computer',
      });
      await ends.settle();
      expect(ends.computer.agreed()).toEqual([]);
      expect(ends.home.state.latest(WIRE_COMPUTER_ID)).toBeNull();
      expect(ends.home.records.hello).toEqual([]);
    },
  },
  {
    name: 'C3: after a redial a computer leaves room for the calls its home still runs: a backlog of 40 draws no refusal',
    async run(runner) {
      const ends = await runner.start({ ...REPORTS, hold: ['tools.call'] });
      await ends.settle();
      for (let n = 0; n < MAX; n += 1) void ends.computer.call(toolCall(n));
      await ends.settle();
      expect(ends.home.served).toHaveLength(MAX);

      await ends.redial();
      await ends.settle();
      const backlog = Array.from({ length: 40 }, (_, i) => ends.computer.call(toolCall(100 + i)));
      await ends.settle();
      // Every place is the home's still: nothing more is sent, nothing refused.
      expect(ends.home.served).toHaveLength(MAX);
      for (let round = 0; round < 5; round += 1) {
        ends.home.release();
        await ends.settle();
        // Each status answer says how many earlier calls still run.
        void ends.computer.call(status('codex'));
        await ends.settle();
      }
      for (const outcome of backlog) await expect(outcome).resolves.toMatchObject({ ok: true });
      expect(ends.home.served).toHaveLength(MAX + 40);
      expect(ends.computer.connected()).toBe(true);
    },
  },
  {
    name: 'C3: a computer that ignores what its home still runs is closed on its 33rd refusal',
    async run(runner) {
      const first = await runner.startUnchecked({ ...REPORTS, hold: ['tools.call'] });
      await first.send(status('codex'), STATUS_1);
      for (let n = 0; n < MAX; n += 1) first.post(toolCall(n), `call-${n}`);
      await first.settle();
      const second = await first.redial();
      await second.send(status('codex'), STATUS_2);
      for (let n = 0; n < 32; n += 1) {
        await expect(second.send(toolCall(100 + n), `late-${n}`)).resolves.toEqual({
          ok: false,
          error: RATE_LIMITED,
        });
      }
      expect(second.home.connected()).toBe(true);
      await second.send(toolCall(200), 'late-last');
      expect(second.home.connected()).toBe(false);
    },
  },
  {
    name: 'C3: redialling after every 31 refusals does not reset the count',
    async run(runner) {
      const first = await runner.startUnchecked({ ...REPORTS, hold: ['tools.call'] });
      await first.send(status('codex'), STATUS_1);
      for (let n = 0; n < MAX; n += 1) first.post(toolCall(n), `call-${n}`);
      await first.settle();
      const second = await first.redial();
      await second.send(status('codex'), STATUS_2);
      for (let n = 0; n < 31; n += 1) second.post(toolCall(100 + n), `late-${n}`);
      await second.settle();
      expect(second.home.connected()).toBe(true);
      const third = await second.redial();
      await third.send(status('codex'), STATUS_3);
      third.post(toolCall(300), 'again-1');
      third.post(toolCall(301), 'again-2');
      await third.settle();
      expect(third.home.connected()).toBe(false);
    },
  },
  {
    name: 'a policy check that throws fails its one call, uncounted, and the connection stays',
    async run(runner) {
      const admit = () => {
        throw new Error('the check broke');
      };
      const ends = await runner.startUnchecked({ ...REPORTS, admit });
      await ends.send(status('codex'), STATUS_1);
      for (let n = 0; n < 40; n += 1) {
        await expect(ends.send(toolCall(n), `broken-${n}`)).resolves.toEqual({
          ok: false,
          error: expect.objectContaining({ status: 500 }),
        });
      }
      expect(ends.home.connected()).toBe(true);
      expect(ends.home.served).toEqual([]);
    },
  },
  {
    name: 'a run of refusals a computer reports is kept once, as one event, and only under its own feature (W6)',
    async run(runner) {
      const refusals = { count: 7, since: '2026-12-01T09:00:00.000Z' };
      const runs = (status('codex') as Extract<RelayCall, { op: 'computer.status' }>).runs;
      const withRefusals: RelayCall = { op: 'computer.status', runs, refusals };
      const agreed = await runner.startUnchecked({
        computer: [...REPORTS.computer, 'computer.status.refusals'],
        home: [...REPORTS.home, 'computer.status.refusals'],
      });
      await expect(agreed.send(withRefusals, STATUS_1)).resolves.toMatchObject({ ok: true });
      // The same status again after a drop: applied once, one event.
      await agreed.send(withRefusals, STATUS_1);
      expect(agreed.home.records.refused).toEqual([{ computerId: WIRE_COMPUTER_ID, ...refusals }]);

      // Outside the agreement it is refused, counted, and kept nowhere.
      const older = await runner.startUnchecked(REPORTS);
      await expect(older.send(withRefusals, STATUS_1)).resolves.toMatchObject({ ok: false });
      expect(older.home.records.refused).toEqual([]);
      expect(older.home.connected()).toBe(true);

      // Nor beside a bare status, where the runs were not agreed either.
      const bare = await runner.startUnchecked({
        computer: [...SESSION_RELAY_FEATURES, 'computer.status'],
        home: ['computer.status'],
      });
      const bareRefusals: RelayCall = { op: 'computer.status', refusals };
      await expect(bare.send(bareRefusals, STATUS_2)).resolves.toMatchObject({ ok: false });
      expect(bare.home.records.refused).toEqual([]);
    },
  },
  {
    name: 'a computer rolled back to a build that reports no runs is present while connected',
    async run(runner) {
      const clock = handClock();
      const ends = await runner.start({ ...REPORTS, now: clock.now });
      await ends.settle();
      expect(ends.home.state.present(WIRE_COMPUTER_ID)).toBe(true);
      // The rolled-back build's hello names no report features, as an older dialer's does.
      await ends.restart('computer', [...SESSION_RELAY_FEATURES, 'tools.list'], { reports: false });
      await ends.settle();
      clock.pass(91_000);
      expect(ends.home.connected()).toBe(true);
      expect(ends.home.state.present(WIRE_COMPUTER_ID)).toBe(true);
    },
  },
];

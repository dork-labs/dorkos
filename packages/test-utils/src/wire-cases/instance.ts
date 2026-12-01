/**
 * One live instance's cases (spec `space-computer-contract` §4.4 and §15.1 H8,
 * step W7, on Security's conditions C0 to C2, C4 and S1 to S6): a second copy
 * of a computer is refused while the first is heard, told once and changing
 * nothing else; a reconnect of the same boot and boot key takes over, and so
 * does any copy once the live one has gone unheard; a copy that leaves
 * `computer.status.runs` out, or a reporting dial against a heard older peer,
 * cannot take over; a status with a missing, unreadable or changed boot is
 * refused with one fixed answer; and a dial that is not live yet has no power
 * over the live one.
 *
 * @module test-utils/wire-cases/instance
 */
import { expect } from 'vitest';
import { SESSION_RELAY_FEATURES } from '@dorkos/shared/session-relay';
import type { RelayCall } from '@dorkos/shared/session-relay-agent-computer';
import { COMPUTER_STATUS_REFUSED, type ComputerStatusRuns } from '@dorkos/shared/wire/status';
import {
  WIRE_BOOT,
  WIRE_COMPUTER_ID,
  wireBootKey,
  type WireCase,
  type WireStart,
} from '../wire-conformance.js';

/** Other boots of the same computer: other processes with the same pin. */
const BOOT_B = '01KJXYKJYW4N8QGQ5W4GB6YB0B';
const BOOT_C = '01KJXYKJYW4N8QGQ5W4GB6YB0C';

const STATUS_1 = '01KJXYKJYW4N8QGQ5W4GB6YS01';
const STATUS_2 = '01KJXYKJYW4N8QGQ5W4GB6YS02';
const STATUS_3 = '01KJXYKJYW4N8QGQ5W4GB6YS03';

/** A status from `bootId`, with its boot key. */
const status = (bootId: string, bootKey = wireBootKey(bootId)): RelayCall => {
  const runs: ComputerStatusRuns = {
    bootId,
    bootKey,
    held: [],
    owed: [],
    owedMore: false,
    chats: [],
    facts: [],
    factsMore: false,
    asks: [],
    runtimes: [],
    outboxFull: false,
  };
  return { op: 'computer.status', runs };
};

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YM9J';
const SESSION = '3f1c2b7a-8d4e-4f6a-9b0c-1d2e3f4a5b6c';
const LIST: RelayCall = { op: 'tools.list', agentId: AGENT, sessionId: SESSION };
const toolCall = (n: number): RelayCall => ({
  op: 'tools.call',
  agentId: AGENT,
  sessionId: SESSION,
  tool: 'mesh_list',
  input: { n },
});

/** What a computer names when it does not report runs. */
const OLDER = [...SESSION_RELAY_FEATURES, 'tools.list', 'tools.call', 'call.cancel'];

/** Both ends report runs. */
const REPORTS: WireStart = {
  computer: [...OLDER, 'computer.status', 'computer.status.runs'],
  home: ['computer.status', 'computer.status.runs', 'tools.list', 'tools.call', 'call.cancel'],
};

/** A clock a case moves by hand. */
function handClock(start = Date.parse('2026-12-01T10:00:00.000Z')) {
  let now = start;
  return {
    now: () => now,
    pass: (ms: number) => {
      now += ms;
    },
  };
}

/** The one answer a refused status gets: fixed, naming nothing about the live copy. */
const REFUSED = { ok: false, error: COMPUTER_STATUS_REFUSED };

/** H8 and Security's rows on it. */
export const INSTANCE_CASES: readonly WireCase[] = [
  {
    name: 'H8: a second copy with another boot is refused while the first is heard, told once, and changes nothing else',
    async run(runner) {
      const clock = handClock();
      const ends = await runner.start({ ...REPORTS, now: clock.now });
      await ends.settle();
      const { state, records } = ends.home;
      // Time passes, so a renewal by a copy would show.
      clock.pass(10_000);
      const heard = state.lastHeardAt(WIRE_COMPUTER_ID);
      const seen = [...records.seen];
      const hello = [...records.hello];

      const copy = await ends.copy({ bootId: BOOT_B });
      await ends.settle();
      expect(copy.duplicate()).toBe(true);
      expect(copy.connected()).toBe(false);
      expect(ends.computer.connected()).toBe(true);
      expect(records.duplicate).toEqual([WIRE_COMPUTER_ID]);
      // Nothing but the event: not presence, not lastSeenAt, not the report.
      expect(state.lastHeardAt(WIRE_COMPUTER_ID)).toBe(heard);
      expect(records.seen).toEqual(seen);
      expect(records.hello).toEqual(hello);
      expect(state.latest(WIRE_COMPUTER_ID)).toMatchObject({ bootId: WIRE_BOOT });

      // A copy naming a new boot on every dial is the same run of refusals: told once.
      const third = await ends.copy({ bootId: BOOT_C });
      await ends.settle();
      expect(third.duplicate()).toBe(true);
      expect(records.duplicate).toEqual([WIRE_COMPUTER_ID]);
      // The live copy still serves.
      const listed = ends.computer.call(LIST);
      await ends.settle();
      await expect(listed).resolves.toMatchObject({ ok: true });
    },
  },
  {
    name: 'H8: a reconnect with the same boot and boot key replaces the live connection',
    async run(runner) {
      const ends = await runner.start(REPORTS);
      await ends.settle();
      const copy = await ends.copy({ bootId: WIRE_BOOT });
      await ends.settle();
      expect(copy.connected()).toBe(true);
      expect(copy.duplicate()).toBe(false);
      expect(ends.computer.connected()).toBe(false);
      expect(ends.home.records.duplicate).toEqual([]);
      expect(ends.home.state.present(WIRE_COMPUTER_ID)).toBe(true);
    },
  },
  {
    name: 'the same boot with another boot key is a second copy while the first is heard, and takes over once it is not',
    async run(runner) {
      const clock = handClock();
      const ends = await runner.start({ ...REPORTS, now: clock.now });
      await ends.settle();
      const forged = await ends.copy({ bootId: WIRE_BOOT, bootKey: 'F'.repeat(43) });
      await ends.settle();
      expect(forged.duplicate()).toBe(true);
      expect(ends.computer.connected()).toBe(true);

      clock.pass(90_000);
      const after = await ends.copy({ bootId: WIRE_BOOT, bootKey: 'F'.repeat(43) });
      await ends.settle();
      expect(after.connected()).toBe(true);
      expect(ends.computer.connected()).toBe(false);
    },
  },
  {
    name: 'same-boot takeovers that repeat while each live one reports are a second copy from the third',
    async run(runner) {
      const ends = await runner.start(REPORTS);
      await ends.settle();
      const first = await ends.copy({ bootId: WIRE_BOOT });
      await ends.settle();
      const second = await ends.copy({ bootId: WIRE_BOOT });
      await ends.settle();
      expect(first.connected()).toBe(false);
      expect(second.connected()).toBe(true);
      expect(ends.home.records.duplicate).toEqual([]);

      const third = await ends.copy({ bootId: WIRE_BOOT });
      await ends.settle();
      expect(third.duplicate()).toBe(true);
      expect(second.connected()).toBe(true);
      expect(ends.home.records.duplicate).toEqual([WIRE_COMPUTER_ID]);
    },
  },
  {
    name: 'a copy that dials after the live one stopped reporting takes over, heartbeats or not',
    async run(runner) {
      const clock = handClock();
      const first = await runner.startUnchecked({ ...REPORTS, now: clock.now });
      await expect(first.send(status(WIRE_BOOT), STATUS_1)).resolves.toMatchObject({ ok: true });
      // Heartbeats for 120 seconds, and no status: it is away, and no longer heard.
      for (let second = 0; second < 120; second += 30) {
        clock.pass(30_000);
        await first.heartbeat();
      }
      expect(first.home.state.present(WIRE_COMPUTER_ID)).toBe(false);
      const copy = await first.another();
      await expect(copy.send(status(BOOT_B), STATUS_2)).resolves.toMatchObject({ ok: true });
      expect(first.home.connected()).toBe(false);
      expect(copy.home.records.duplicate).toEqual([]);
      expect(copy.home.state.latest(WIRE_COMPUTER_ID)).toMatchObject({ bootId: BOOT_B });
    },
  },
  {
    name: 'a copy that leaves computer.status.runs out cannot replace a heard live one that reports, and can once it is not heard',
    async run(runner) {
      const clock = handClock();
      const ends = await runner.start({ ...REPORTS, now: clock.now });
      await ends.settle();
      const copy = await ends.copy({ bootId: BOOT_B, features: OLDER, reports: false });
      await ends.settle();
      expect(copy.connected()).toBe(false);
      expect(ends.computer.connected()).toBe(true);
      expect(ends.home.records.duplicate).toEqual([WIRE_COMPUTER_ID]);

      clock.pass(90_000);
      const later = await ends.copy({ bootId: BOOT_C, features: OLDER, reports: false });
      await ends.settle();
      expect(later.connected()).toBe(true);
      expect(ends.computer.connected()).toBe(false);
    },
  },
  {
    name: 'a dial that reports runs does not replace a heard older live one: the fixed refusal',
    async run(runner) {
      const older = await runner.startUnchecked({ ...REPORTS, computer: OLDER });
      expect(older.home.state.present(WIRE_COMPUTER_ID)).toBe(true);
      const reporting = await older.another(REPORTS.computer);
      await expect(reporting.send(status(BOOT_B), STATUS_1)).resolves.toEqual(REFUSED);
      expect(reporting.home.connected()).toBe(false);
      expect(older.home.connected()).toBe(true);
      expect(older.home.records.duplicate).toEqual([WIRE_COMPUTER_ID]);
      // Once the older one is gone, the reporting one is live.
      older.drop();
      const after = await older.another(REPORTS.computer);
      await expect(after.send(status(BOOT_B), STATUS_2)).resolves.toMatchObject({ ok: true });
    },
  },
  {
    name: 'a status with no boot is refused with the fixed answer, and the connection closes',
    async run(runner) {
      const ends = await runner.startUnchecked(REPORTS);
      await expect(ends.send({ op: 'computer.status' }, STATUS_1)).resolves.toEqual(REFUSED);
      expect(ends.home.connected()).toBe(false);
      expect(ends.home.state.present(WIRE_COMPUTER_ID)).toBe(false);
    },
  },
  {
    name: 'a status that changes its boot on a live connection is refused, and the connection closes',
    async run(runner) {
      const ends = await runner.startUnchecked(REPORTS);
      await expect(ends.send(status(WIRE_BOOT), STATUS_1)).resolves.toMatchObject({ ok: true });
      await expect(ends.send(status(BOOT_B), STATUS_2)).resolves.toEqual(REFUSED);
      expect(ends.home.connected()).toBe(false);
      expect(ends.home.state.latest(WIRE_COMPUTER_ID)).toMatchObject({ bootId: WIRE_BOOT });
    },
  },
  {
    name: 'a status whose boot does not read gets the fixed refusal on a dial not live yet, and never makes it live',
    async run(runner) {
      const ends = await runner.startUnchecked(REPORTS);
      await expect(ends.send(status('not-a-boot'), STATUS_1)).resolves.toEqual(REFUSED);
      expect(ends.home.connected()).toBe(false);
      expect(ends.home.state.present(WIRE_COMPUTER_ID)).toBe(false);
      expect(ends.home.state.latest(WIRE_COMPUTER_ID)).toBeNull();
    },
  },
  {
    name: 'a dial not live yet cannot give up the live one’s calls: its cancel closes it, and the call runs on',
    async run(runner) {
      const live = await runner.startUnchecked({ ...REPORTS, hold: ['tools.call'] });
      await live.send(status(WIRE_BOOT), STATUS_1);
      live.post(toolCall(1), STATUS_3);
      await live.settle();
      expect(live.home.served).toHaveLength(1);

      const pending = await live.another();
      await pending.cancel(STATUS_3);
      expect(pending.home.connected()).toBe(false);
      expect(live.home.cancelled()).toBe(0);
      // The live one may still give up its own call.
      await live.cancel(STATUS_3);
      expect(live.home.cancelled()).toBe(1);
    },
  },
  {
    name: 'a dial not live yet cannot spend the computer’s refusals: its first call closes it, uncounted',
    async run(runner) {
      const live = await runner.startUnchecked(REPORTS);
      await live.send(status(WIRE_BOOT), STATUS_1);
      const pending = await live.another();
      for (let n = 0; n < 33; n += 1) pending.post(toolCall(n), `pending-${n}`);
      await pending.settle();
      expect(pending.home.connected()).toBe(false);
      expect(live.home.served).toEqual([]);
      // The live one still has all 32 of its refusals to spend before it is closed.
      const unreadable = { op: 'tools.unknown' } as unknown as RelayCall;
      for (let n = 0; n < 32; n += 1) await live.send(unreadable, `bad-${n}`);
      expect(live.home.connected()).toBe(true);
      await live.send(unreadable, 'bad-last');
      expect(live.home.connected()).toBe(false);
    },
  },
];

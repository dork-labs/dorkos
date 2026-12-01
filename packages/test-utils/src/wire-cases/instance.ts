/**
 * One live instance's cases (spec `space-computer-contract` §4.4 and §15.1 H8,
 * step W7, signed by Security): a second copy of a computer is refused while
 * the first is heard, told once and changing nothing else; a reconnect of the
 * same boot, or a copy dialling after the live one went silent, takes over; a
 * copy that leaves `computer.status.runs` out cannot take over; and a status
 * with a missing or changed boot is refused with one fixed answer.
 *
 * @module test-utils/wire-cases/instance
 */
import { expect } from 'vitest';
import { SESSION_RELAY_FEATURES } from '@dorkos/shared/session-relay';
import type { RelayCall } from '@dorkos/shared/session-relay-agent-computer';
import { COMPUTER_STATUS_REFUSED, type ComputerStatusRuns } from '@dorkos/shared/wire/status';
import { WIRE_BOOT, WIRE_COMPUTER_ID, type WireCase, type WireStart } from '../wire-conformance.js';

/** Other boots of the same computer: another process with the same pin. */
const BOOT_B = '01KJXYKJYW4N8QGQ5W4GB6YB0B';
const BOOT_C = '01KJXYKJYW4N8QGQ5W4GB6YB0C';

const STATUS_1 = '01KJXYKJYW4N8QGQ5W4GB6YS01';
const STATUS_2 = '01KJXYKJYW4N8QGQ5W4GB6YS02';

/** A status from `bootId`. */
const status = (bootId: string): RelayCall => {
  const runs: ComputerStatusRuns = {
    bootId,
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

/** Both ends report runs. */
const REPORTS: WireStart = {
  computer: [...SESSION_RELAY_FEATURES, 'computer.status', 'computer.status.runs', 'tools.list'],
  home: ['computer.status', 'computer.status.runs', 'tools.list'],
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
      const ends = await runner.start(REPORTS);
      await ends.settle();
      const { state, records } = ends.home;
      const heard = state.lastHeardAt(WIRE_COMPUTER_ID);
      const seen = [...records.seen];
      const hello = [...records.hello];

      const copy = await ends.copy(BOOT_B);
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

      // Another copy in the same run of refusals is refused, and not told again.
      const third = await ends.copy(BOOT_C);
      await ends.settle();
      expect(third.duplicate()).toBe(true);
      expect(records.duplicate).toEqual([WIRE_COMPUTER_ID]);
      // The live copy still serves.
      const listed = ends.computer.call({
        op: 'tools.list',
        agentId: '01KJXYKJYW4N8QGQ5W4GB6YM9J',
        sessionId: '3f1c2b7a-8d4e-4f6a-9b0c-1d2e3f4a5b6c',
      });
      await ends.settle();
      await expect(listed).resolves.toMatchObject({ ok: true });
    },
  },
  {
    name: 'H8: a reconnect with the same boot replaces the live connection',
    async run(runner) {
      const ends = await runner.start(REPORTS);
      await ends.settle();
      const copy = await ends.copy(WIRE_BOOT);
      await ends.settle();
      expect(copy.connected()).toBe(true);
      expect(copy.duplicate()).toBe(false);
      expect(ends.computer.connected()).toBe(false);
      expect(ends.home.records.duplicate).toEqual([]);
      expect(ends.home.state.present(WIRE_COMPUTER_ID)).toBe(true);
    },
  },
  {
    name: 'a copy that dials after the live one went silent for the lease takes over',
    async run(runner) {
      const clock = handClock();
      const ends = await runner.start({ ...REPORTS, now: clock.now });
      await ends.settle();
      clock.pass(90_000);
      const copy = await ends.copy(BOOT_B);
      await ends.settle();
      expect(copy.connected()).toBe(true);
      expect(ends.computer.connected()).toBe(false);
      expect(ends.home.records.duplicate).toEqual([]);
      expect(ends.home.state.latest(WIRE_COMPUTER_ID)).toMatchObject({ bootId: BOOT_B });
    },
  },
  {
    name: 'a copy that leaves computer.status.runs out cannot replace a live one that reports',
    async run(runner) {
      const ends = await runner.start(REPORTS);
      await ends.settle();
      const copy = await ends.copy(BOOT_B, [...SESSION_RELAY_FEATURES, 'tools.list']);
      await ends.settle();
      expect(copy.connected()).toBe(false);
      expect(ends.computer.connected()).toBe(true);
      expect(ends.home.records.duplicate).toEqual([WIRE_COMPUTER_ID]);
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
    name: 'a status whose boot does not read is refused and never makes the connection live',
    async run(runner) {
      const ends = await runner.startUnchecked(REPORTS);
      const malformed = status('not-a-boot') as RelayCall;
      await expect(ends.send(malformed, STATUS_1)).resolves.toMatchObject({
        ok: false,
        error: { code: 'needs_update' },
      });
      expect(ends.home.state.present(WIRE_COMPUTER_ID)).toBe(false);
      expect(ends.home.state.latest(WIRE_COMPUTER_ID)).toBeNull();
    },
  },
];

/**
 * The runner lease's fields (spec `space-computer-contract` §5.9 and §9, step
 * W18): the leases a status names, the renewals an answer carries, and a
 * remove's `released`. Each round-trips (O2), rides only under `runner.lease`,
 * and is refused past its caps.
 */
import { describe, expect, it } from 'vitest';
import { parseAgentsSyncAnswer } from '../agents.js';
import {
  ComputerStatusAnswerSchema,
  ComputerStatusCallSchema,
  RUNNER_LEASE_FEATURE,
  RUNNER_LEASE_MAX_AGENTS,
  RUNNER_LEASE_MAX_LIFE_MS,
  statusAnswerFieldOutsideAgreed,
} from '../status.js';
import { AGENT_COMPUTER_FEATURES } from '../features.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';

/** Ids a list can hold, all different. */
const agents = (n: number) =>
  Array.from({ length: n }, (_, i) => `01KJXYKJYW4N8QGQ5W4G${String(i).padStart(6, '0')}`);

const roundTrip = <T>(value: T): unknown => JSON.parse(JSON.stringify(value));

describe('the leases a status names', () => {
  it('round-trip, with `more` only on a full list', () => {
    const call = { op: 'computer.status' as const, leases: { held: [AGENT], more: false } };
    expect(ComputerStatusCallSchema.parse(roundTrip(call))).toEqual(call);
    const full = { held: agents(RUNNER_LEASE_MAX_AGENTS), more: true };
    expect(
      ComputerStatusCallSchema.safeParse({ op: 'computer.status', leases: full }).success
    ).toBe(true);
    const short = { held: [AGENT], more: true };
    expect(
      ComputerStatusCallSchema.safeParse({ op: 'computer.status', leases: short }).success
    ).toBe(false);
  });

  it('refuse a list over the cap, and an unknown field', () => {
    const over = { held: agents(RUNNER_LEASE_MAX_AGENTS + 1), more: false };
    expect(
      ComputerStatusCallSchema.safeParse({ op: 'computer.status', leases: over }).success
    ).toBe(false);
    const extra = { held: [AGENT], more: false, until: 1 };
    expect(
      ComputerStatusCallSchema.safeParse({ op: 'computer.status', leases: extra }).success
    ).toBe(false);
  });
});

describe('the leases an answer renews', () => {
  it('round-trip, and ride only under runner.lease', () => {
    const answer = { ok: true as const, leases: [{ agentId: AGENT, lifeMs: 300_000 }] };
    expect(ComputerStatusAnswerSchema.parse(roundTrip(answer))).toEqual(answer);
    expect(RUNNER_LEASE_FEATURE).toBe('runner.lease');
    expect(AGENT_COMPUTER_FEATURES).toContain(RUNNER_LEASE_FEATURE);
    expect(statusAnswerFieldOutsideAgreed(answer, ['computer.status', 'rules.copy'])).toBe(
      'runner.lease'
    );
    expect(statusAnswerFieldOutsideAgreed(answer, ['computer.status', 'runner.lease'])).toBeNull();
  });

  it('refuse a life past five minutes, none, and a list over the cap', () => {
    const at = (lifeMs: number) => ({ ok: true, leases: [{ agentId: AGENT, lifeMs }] });
    expect(ComputerStatusAnswerSchema.safeParse(at(RUNNER_LEASE_MAX_LIFE_MS + 1)).success).toBe(
      false
    );
    expect(ComputerStatusAnswerSchema.safeParse(at(0)).success).toBe(false);
    const over = agents(RUNNER_LEASE_MAX_AGENTS + 1).map((agentId) => ({ agentId, lifeMs: 1 }));
    expect(ComputerStatusAnswerSchema.safeParse({ ok: true, leases: over }).success).toBe(false);
  });
});

describe('a remove’s answer', () => {
  const remove = { op: 'agents.sync', agentId: AGENT, remove: true } as const;

  it('carries `released` exactly when runner.lease is agreed', () => {
    const released = { agentId: AGENT, released: true };
    expect(parseAgentsSyncAnswer(remove, released, ['agents.sync', 'runner.lease'])).toEqual(
      released
    );
    expect(parseAgentsSyncAnswer(remove, released, ['agents.sync'])).toBeNull();
    expect(parseAgentsSyncAnswer(remove, { agentId: AGENT }, ['runner.lease'])).toBeNull();
    expect(parseAgentsSyncAnswer(remove, { agentId: AGENT }, [])).toEqual({ agentId: AGENT });
  });
});

/**
 * The rules copy's envelope and frames (spec `space-computer-contract` §5.6,
 * W10): each round-trips through JSON (O2), an unknown field is refused, and a
 * copy over its cap is refused, never cut short.
 */
import { describe, expect, it } from 'vitest';
import { AGENT_COMPUTER_MAX_BODY_BYTES } from '../../session-relay-agent-computer.js';
import { HomeToAgentComputerFrameSchema } from '../reads.js';
import {
  RULES_COPY_MAX_BYTES,
  RulesCopySchema,
  RulesDropAnswerSchema,
  RulesDropSchema,
  RulesPutAnswerSchema,
  RulesPutSchema,
  RulesRequestFrameSchema,
  SignedRulesCopySchema,
  encodeRulesCopy,
  encodeRulesCopyBody,
  encodeRulesFrame,
  parseRulesAnswer,
  readRulesCopy,
  type RulesCopy,
} from '../rules.js';
import {
  COMPUTER_STATUS_MAX_RENEWALS,
  ComputerStatusAnswerSchema,
  statusAnswerFieldOutsideAgreed,
} from '../status.js';

const RUN = '01KJXYKJYW4N8QGQ5W4GB6YR01';
const COPY: RulesCopy = {
  version: 2,
  computerId: 'cmp-otter',
  agentId: '01KJXYKJYW4N8QGQ5W4GB6YA01',
  runId: RUN,
  sessionId: '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b',
  lifeMs: 300_000,
  phase: 'turn',
  rules: {},
};
const BACKGROUND: RulesCopy = {
  ...COPY,
  phase: 'background',
  backgroundWorkIds: ['task-1'],
  deadlineMs: 14_400_000,
};
const SIGNED = { runId: RUN, copy: 'dorkos-agent-rules/v1\n{}', signature: 'A'.repeat(86) };

const roundTrip = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe('the copy', () => {
  it('round-trips through JSON and through its signed bytes', () => {
    for (const copy of [COPY, BACKGROUND]) {
      expect(RulesCopySchema.parse(roundTrip(copy))).toEqual(copy);
      const encoded = encodeRulesCopyBody(copy);
      if (!encoded.ok) throw new Error(encoded.reason);
      expect(readRulesCopy(encoded.bytes)).toEqual({ ok: true, copy });
    }
  });

  it('refuses an unknown field, at the top and inside its rules', () => {
    for (const body of [
      { ...COPY, notAfter: '2026-12-22T00:00:00Z' },
      { ...COPY, hostId: 'host-1' },
      { ...COPY, rules: { level: 'full' } },
    ]) {
      expect(RulesCopySchema.safeParse(body).success).toBe(false);
      expect(encodeRulesCopyBody(body as RulesCopy)).toEqual({ ok: false, reason: 'shape' });
      expect(readRulesCopy(encodeRulesCopy(body as never))).toEqual({ ok: false, reason: 'shape' });
    }
  });

  it('never carries a wall-clock notAfter, anywhere in the copy', () => {
    const notAfter = '2026-12-22T00:00:00Z';
    for (const body of [
      { ...COPY, notAfter },
      { ...COPY, rules: { notAfter } },
      { ...COPY, rules: { grants: { notAfter } } },
      { ...BACKGROUND, notAfter: 0 },
    ]) {
      expect(RulesCopySchema.safeParse(body).success, JSON.stringify(body)).toBe(false);
      expect(readRulesCopy(encodeRulesCopy(body as never))).toEqual({ ok: false, reason: 'shape' });
    }
  });

  it('keeps background fields to a background copy, and a life to 5 minutes', () => {
    for (const body of [
      { ...COPY, deadlineMs: 1 },
      { ...COPY, backgroundWorkIds: ['task-1'] },
      { ...BACKGROUND, deadlineMs: undefined },
      { ...COPY, lifeMs: 300_001 },
      { ...COPY, lifeMs: 0 },
    ]) {
      expect(RulesCopySchema.safeParse(body).success, JSON.stringify(body)).toBe(false);
    }
  });

  it('refuses a copy over its cap out loud, never cut short', () => {
    const big = {
      ...BACKGROUND,
      backgroundWorkIds: Array.from({ length: 64 }, () => 'w'.repeat(200)),
    };
    expect(encodeRulesCopyBody(big)).toEqual({ ok: false, reason: 'too_large' });
    const overCap = encodeRulesCopy(big as never);
    expect(overCap.length).toBeGreaterThan(RULES_COPY_MAX_BYTES);
    expect(readRulesCopy(overCap)).toEqual({ ok: false, reason: 'too_large' });
    expect(SignedRulesCopySchema.safeParse({ ...SIGNED, copy: text(overCap) }).success).toBe(false);
    // Bytes, not characters: 12 KiB of two-byte characters is over the cap.
    expect(SignedRulesCopySchema.safeParse({ ...SIGNED, copy: 'é'.repeat(7000) }).success).toBe(
      false
    );
  });
});

describe('rules.put and rules.drop', () => {
  const put = { op: 'rules.put', ...SIGNED };
  const drop = { op: 'rules.drop', runId: RUN };

  it('round-trip through JSON, with their answers and inside the home’s frames', () => {
    expect(RulesPutSchema.parse(roundTrip(put))).toEqual(put);
    expect(RulesDropSchema.parse(roundTrip(drop))).toEqual(drop);
    expect(RulesPutAnswerSchema.parse(roundTrip({ runId: RUN, version: 3 }))).toEqual({
      runId: RUN,
      version: 3,
    });
    expect(RulesDropAnswerSchema.parse(roundTrip({ runId: RUN }))).toEqual({ runId: RUN });
    for (const request of [put, drop]) {
      const frame = { type: 'request', id: 'req-1', request };
      expect(RulesRequestFrameSchema.parse(roundTrip(frame))).toEqual(frame);
      expect(HomeToAgentComputerFrameSchema.parse(roundTrip(frame))).toEqual(frame);
    }
  });

  it('refuse an unknown field', () => {
    expect(RulesPutSchema.safeParse({ ...put, notAfter: 1 }).success).toBe(false);
    expect(RulesDropSchema.safeParse({ ...drop, version: 1 }).success).toBe(false);
    expect(RulesPutAnswerSchema.safeParse({ runId: RUN, version: 1, ok: true }).success).toBe(
      false
    );
  });
});

describe('the rules answer matcher', () => {
  const encoded = encodeRulesCopyBody(COPY);
  if (!encoded.ok) throw new Error(encoded.reason);
  const put = { op: 'rules.put' as const, ...SIGNED, copy: text(encoded.bytes) };
  const drop = { op: 'rules.drop' as const, runId: RUN };
  const OTHER = '01KJXYKJYW4N8QGQ5W4GB6YR02';

  it('takes only the answer naming this run and this copy’s version', () => {
    expect(parseRulesAnswer(put, { runId: RUN, version: 2 })).toEqual({ runId: RUN, version: 2 });
    expect(parseRulesAnswer(put, { runId: RUN, version: 1 })).toBeNull();
    expect(parseRulesAnswer(put, { runId: OTHER, version: 2 })).toBeNull();
    expect(parseRulesAnswer(put, { runId: RUN })).toBeNull();
    expect(parseRulesAnswer(drop, { runId: RUN })).toEqual({ runId: RUN });
    expect(parseRulesAnswer(drop, { runId: OTHER })).toBeNull();
    expect(parseRulesAnswer(drop, { runId: RUN, version: 2 })).toBeNull();
  });

  it('encodes a frame the computer decodes, and nothing malformed', () => {
    const textFrame = encodeRulesFrame('r1', put);
    expect(textFrame).not.toBeNull();
    expect(HomeToAgentComputerFrameSchema.parse(JSON.parse(textFrame!))).toEqual({
      type: 'request',
      id: 'r1',
      request: put,
    });
    expect(encodeRulesFrame('r1', { ...drop, runId: 'nope' })).toBeNull();
  });
});

describe('renewals in computer.status’s answer', () => {
  it('round-trip, and ride only under rules.copy', () => {
    const answer = { ok: true as const, renewals: [SIGNED] };
    expect(ComputerStatusAnswerSchema.parse(roundTrip(answer))).toEqual(answer);
    expect(statusAnswerFieldOutsideAgreed(answer, ['computer.status'])).toBe('rules.copy');
    expect(statusAnswerFieldOutsideAgreed(answer, ['computer.status', 'rules.copy'])).toBeNull();
    expect(statusAnswerFieldOutsideAgreed({ ok: true }, [])).toBeNull();
    expect(
      ComputerStatusAnswerSchema.safeParse({ ok: true, renewals: [{ ...SIGNED, extra: 1 }] })
        .success
    ).toBe(false);
  });

  it('fit one body at the cap, even with every byte escaped', () => {
    const worst = { ...SIGNED, copy: '"'.repeat(RULES_COPY_MAX_BYTES) };
    const answer = {
      ok: true,
      renewals: Array.from({ length: COMPUTER_STATUS_MAX_RENEWALS }, () => worst),
    };
    expect(ComputerStatusAnswerSchema.safeParse(answer).success).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(answer)).length).toBeLessThanOrEqual(
      AGENT_COMPUTER_MAX_BODY_BYTES
    );
    const tooMany = { ok: true, renewals: [...answer.renewals, worst] };
    expect(ComputerStatusAnswerSchema.safeParse(tooMany).success).toBe(false);
  });
});

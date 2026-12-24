import { describe, expect, it } from 'vitest';
import {
  personsOwnStart,
  StartTurnInputSchema,
  TurnStartRequestSchema,
  WakeRequestSchema,
  wordsWaitInComposer,
} from '../turn-port.js';
import { AGENT, RUN, SESSION } from './turn-port-samples.fixture.js';

const TYPED = {
  sessionId: SESSION,
  agentId: AGENT,
  content: 'Hello',
  origin: { kind: 'interactive' },
  tier: 'owner',
} as const;
const { content: _words, ...NO_WORDS } = TYPED;
const COMPACT = { ...NO_WORDS, commandIntent: { id: 'compact', instructions: 'keep the API' } };

describe('a start carries words or a command intent, exactly one', () => {
  it('takes a /compact with no words, on both faces', () => {
    expect(StartTurnInputSchema.safeParse(COMPACT).success).toBe(true);
    const request = { ...COMPACT, runId: RUN, attempt: 1, wireOrigin: 'chat' };
    expect(TurnStartRequestSchema.safeParse(request).success).toBe(true);
  });

  it('refuses a start with neither', () => {
    expect(StartTurnInputSchema.safeParse(NO_WORDS).success).toBe(false);
    const request = { ...NO_WORDS, runId: RUN, attempt: 1, wireOrigin: 'chat' };
    expect(TurnStartRequestSchema.safeParse(request).success).toBe(false);
  });

  it('refuses a start with both', () => {
    expect(StartTurnInputSchema.safeParse({ ...COMPACT, content: 'Hello' }).success).toBe(false);
    const request = { ...COMPACT, content: 'Hello', runId: RUN, attempt: 1, wireOrigin: 'chat' };
    expect(TurnStartRequestSchema.safeParse(request).success).toBe(false);
  });

  it('refuses an intent that is not runtime-fulfilled', () => {
    const clear = { ...NO_WORDS, commandIntent: { id: 'clear' } };
    expect(StartTurnInputSchema.safeParse(clear).success).toBe(false);
  });

  it('a wake always carries words and never a command intent', () => {
    const wake = { sourceKind: 'approval', eventId: 'e1' };
    expect(WakeRequestSchema.safeParse({ ...wake, start: TYPED }).success).toBe(true);
    expect(WakeRequestSchema.safeParse({ ...wake, start: NO_WORDS }).success).toBe(false);
    expect(WakeRequestSchema.safeParse({ ...wake, start: COMPACT }).success).toBe(false);
  });
});

describe('a /compact is a typed message that is not words', () => {
  it('never waits in the person’s composer, where the same typed message does', () => {
    expect(wordsWaitInComposer(TYPED)).toBe(true);
    expect(wordsWaitInComposer(StartTurnInputSchema.parse(COMPACT))).toBe(false);
  });

  it('keeps the typed message’s origin, so it is the person’s own start', () => {
    const compact = StartTurnInputSchema.parse(COMPACT);
    expect(compact.origin).toEqual(TYPED.origin);
    expect(personsOwnStart(compact)).toBe(personsOwnStart(TYPED));
  });
});

/**
 * A turn's stop, a person's answer and the end of chats over the wire (spec
 * `space-computer-contract` §5.2, §6.2, step W16): each runs in process and
 * over the real channel, and comes out the same (N1).
 *
 * - a stop answers the computer's receipt: `closed` for a run it holds,
 *   `not-running` for one it does not (O9's home half);
 * - an answer is applied once: the same run, ask and digest again is refused
 *   (D8's computer half, in the suite's fake computer until W20);
 * - `sessions.end` answers the chats it ended (O20);
 * - a home that did not agree an operation's feature sends nothing.
 *
 * @module test-utils/wire-cases/turn-controls
 */
import { expect } from 'vitest';
import { SESSION_RELAY_FEATURES } from '@dorkos/shared/session-relay';
import type { WireCase, WireStart } from '../wire-conformance.js';

const RUN = '01KJXYKJYW4N8QGQ5W4GB6YT11';
const NEVER_SENT = '01KJXYKJYW4N8QGQ5W4GB6YT12';
const CHAT = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';

/** Both ends keep rules copies and speak the whole turn. */
const TURNS: WireStart = {
  computer: [...SESSION_RELAY_FEATURES],
  home: [
    'computer.status',
    'computer.status.runs',
    'rules.copy',
    'turn.start',
    'turn.start.run',
    'turn.stop',
    'turn.answer',
    'sessions.end',
  ],
  rules: true,
};

/** Start both ends, and a run the computer holds. */
async function holding(runner: Parameters<WireCase['run']>[0], start: Partial<WireStart> = {}) {
  const ends = await runner.start({ ...TURNS, ...start });
  await ends.settle();
  const rules = ends.rules;
  if (!rules) throw new Error('The case started no rules copies');
  const put = rules.put(RUN);
  await ends.settle();
  await put;
  const started = rules.start(RUN);
  await ends.settle();
  await started;
  return { ends, rules };
}

/** One request to its answer. */
async function sent<T>(ends: { settle(): Promise<void> }, send: Promise<T>): Promise<T> {
  await ends.settle();
  return send;
}

const ANSWER = {
  op: 'turn.answer',
  runId: RUN,
  askId: 'toolu_1',
  inputDigest: 'c'.repeat(64),
  response: { kind: 'tool', approved: true },
} as const;

/** W16's turn operations over the wire. */
export const TURN_CONTROL_CASES: readonly WireCase[] = [
  {
    name: 'W16: a stop answers the computer’s receipt, closed for a run it holds',
    async run(runner) {
      const { ends, rules } = await holding(runner);
      await expect(sent(ends, rules.control({ op: 'turn.stop', runId: RUN }))).resolves.toEqual({
        ok: true,
        body: { outcome: 'closed', runtime: 'test-mode' },
      });
      const other = await sent(ends, rules.control({ op: 'turn.stop', runId: NEVER_SENT }));
      expect(other).toEqual({ ok: true, body: { outcome: 'not-running', runtime: 'test-mode' } });
    },
  },
  {
    name: 'W16: an answer is applied once; the same ask and digest again is refused',
    async run(runner) {
      const { ends, rules } = await holding(runner);
      const first = await sent(ends, rules.control(ANSWER));
      expect(first).toEqual({ ok: true, body: { ok: true } });
      const again = await sent(ends, rules.control(ANSWER));
      expect(again).toEqual({ ok: true, body: { ok: false } });
    },
  },
  {
    name: 'W16: sessions.end answers the chats it ended',
    async run(runner) {
      const { ends, rules } = await holding(runner);
      const ended = await sent(ends, rules.control({ op: 'sessions.end', sessionIds: [CHAT] }));
      expect(ended).toEqual({ ok: true, body: { ended: [CHAT] } });
    },
  },
  {
    name: 'W16: a home that did not agree turn.answer sends none',
    async run(runner) {
      const home = TURNS.home.filter((feature) => feature !== 'turn.answer');
      const { ends, rules } = await holding(runner, { home });
      const answer = await sent(ends, rules.control(ANSWER));
      expect(answer).toEqual({
        ok: false,
        error: expect.objectContaining({ code: 'needs_update', feature: 'turn.answer' }),
      });
    },
  },
];

/**
 * @vitest-environment node
 *
 * A stricter rules push and what an unacknowledged put leads to (spec
 * `space-computer-contract` §5.6; W16; proofs D6 and D17's push half):
 *
 * - a stricter put with no acknowledgement in 5 seconds, the channel up, is
 *   told to the hook as stricter (startup stops the run then), once;
 * - a stricter put the channel never carried is not told: it is sent again,
 *   byte for byte at the same version, when the computer is back, and its
 *   5 seconds start again then;
 * - a put lost to a drop is sent again at the same version and acknowledged
 *   once; a copy dropped or past its view is never sent again.
 */
import { generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RelayError } from '@dorkos/shared/session-relay';
import { RulesRequestFrameSchema } from '@dorkos/shared/wire/rules';
import { RULES } from '../../../session-relay/rules-copy/__tests__/rules-fixture.js';
import { HomeRules, type RulesChannel, type UnacknowledgedPut } from '../home-rules.js';
import type { RulesCopyRun } from '../rules-signer.js';

const homeKey = generateKeyPairSync('ed25519');
const COMPUTER = 'cmp-otter';
const RUN = '01KJXYKJYW4N8QGQ5W4GB6Y001';
const RUN_COPY: RulesCopyRun = {
  computerId: COMPUTER,
  agentId: '01KJXYKJYW4N8QGQ5W4GB6YA01',
  runId: RUN,
  sessionId: '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b',
  phase: 'turn',
};
/** How long a stricter change waits for its acknowledgement (§5.6). */
const STRICTER_ACK_MS = 5_000;
const DROPPED: RelayError = { status: 503, code: 'internal', message: 'Not connected.' };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** The home's rules, with versions counted per run and every hook call kept. */
function home() {
  let version = 0;
  const rules = new HomeRules(
    {
      builder: { rules: () => RULES },
      versions: { next: () => ++version },
      lease: { leftMs: () => 300_000 },
      sign: (data) => sign(null, data, homeKey.privateKey),
    },
    () => Date.now()
  );
  const told: UnacknowledgedPut[] = [];
  rules.onUnacknowledged((put) => told.push(put));
  return { rules, told };
}

/** A computer's end that answers each put as `mode` says, keeping every frame's text. */
function computer() {
  const texts: string[] = [];
  let mode: 'ack' | 'drop' | 'silent' = 'ack';
  const end: RulesChannel = {
    computerId: COMPUTER,
    sendControl: (_features, encode, parse) => {
      const text = encode('c1')!;
      if (mode === 'drop') return Promise.resolve({ ok: false, error: DROPPED });
      texts.push(text);
      if (mode === 'silent') return new Promise(() => {});
      const { request } = RulesRequestFrameSchema.parse(JSON.parse(text));
      const body = request.op === 'rules.put' ? { runId: RUN, version: versionOf(text) } : request;
      return Promise.resolve({ ok: true, body: parse(body) });
    },
  };
  return { end, texts, set: (next: typeof mode) => (mode = next) };
}

/** The version a put's signed copy carries. */
function versionOf(text: string): number {
  const { request } = RulesRequestFrameSchema.parse(JSON.parse(text));
  if (request.op !== 'rules.put') return 0;
  return (JSON.parse(request.copy.slice(request.copy.indexOf('\n') + 1)) as { version: number })
    .version;
}

describe('a stricter push (D6, D17)', () => {
  it('is told as stricter, once, with no acknowledgement in 5 seconds while the channel is up', async () => {
    const { rules, told } = home();
    const end = computer();
    end.set('silent');
    void rules.putRules(end.end, RUN_COPY, undefined, { stricter: true });
    await vi.advanceTimersByTimeAsync(STRICTER_ACK_MS - 1);
    expect(told).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(told).toEqual([expect.objectContaining({ runId: RUN, version: 1, stricter: true })]);
    await vi.advanceTimersByTimeAsync(STRICTER_ACK_MS * 2);
    expect(told).toHaveLength(1);
  });

  it('acknowledged in time, is told nothing', async () => {
    const { rules, told } = home();
    const end = computer();
    await expect(rules.putRules(end.end, RUN_COPY, undefined, { stricter: true })).resolves.toEqual(
      { ok: true, version: 1 }
    );
    await vi.advanceTimersByTimeAsync(STRICTER_ACK_MS * 2);
    expect(told).toEqual([]);
  });

  it('lost to a drop, stops nothing, and goes again at the same version when the computer is back', async () => {
    const { rules, told } = home();
    const end = computer();
    end.set('drop');
    await rules.putRules(end.end, RUN_COPY, undefined, { stricter: true });
    expect(told).toEqual([]);
    end.set('silent');
    void rules.resendUnacknowledged(end.end);
    await vi.advanceTimersByTimeAsync(0);
    expect(end.texts.map(versionOf)).toEqual([1]);
    // Its 5 seconds count again from the resend: unacknowledged, the run is stopped then.
    await vi.advanceTimersByTimeAsync(STRICTER_ACK_MS);
    expect(told).toEqual([expect.objectContaining({ runId: RUN, version: 1, stricter: true })]);
  });
});

describe('a put sent again at the same version (D6)', () => {
  it('goes byte for byte, is acknowledged once, and is never sent a third time', async () => {
    const { rules } = home();
    const end = computer();
    end.set('drop');
    await rules.putRules(end.end, RUN_COPY);
    end.set('ack');
    await rules.resendUnacknowledged(end.end);
    await rules.resendUnacknowledged(end.end);
    expect(end.texts).toHaveLength(1);
    expect(versionOf(end.texts[0]!)).toBe(1);
  });

  it('is never sent again once its copy was dropped', async () => {
    const { rules } = home();
    const end = computer();
    end.set('drop');
    await rules.putRules(end.end, RUN_COPY);
    await rules.dropRules(end.end, RUN);
    end.set('ack');
    await rules.resendUnacknowledged(end.end);
    expect(end.texts).toEqual([]);
  });

  it('only the run’s latest put goes again, never an older version', async () => {
    const { rules } = home();
    const end = computer();
    end.set('drop');
    await rules.putRules(end.end, RUN_COPY);
    await rules.putRules(end.end, RUN_COPY);
    end.set('ack');
    await rules.resendUnacknowledged(end.end);
    expect(end.texts.map(versionOf)).toEqual([2]);
  });
});

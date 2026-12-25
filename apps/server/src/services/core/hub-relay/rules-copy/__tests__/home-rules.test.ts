/**
 * @vitest-environment node
 *
 * The home's half of the rules copy (spec `space-computer-contract` §5.6,
 * W10): the signer raises the version through its port and signs under the
 * rules label, puts and drops go on the control lane and are matched to
 * their answers, the home's view lasts the life plus 90 seconds, renewals cap
 * at 24 per answer with the rest in the next, and an unacknowledged put is
 * told to the hook.
 */
import { generateKeyPairSync, sign, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { RelayError } from '@dorkos/shared/session-relay';
import {
  AGENT_RULES_LABEL_LINE,
  RulesRequestFrameSchema,
  readRulesCopy,
  type RulesCopy,
} from '@dorkos/shared/wire/rules';
import { COMPUTER_STATUS_MAX_RENEWALS } from '@dorkos/shared/wire/status';
import { SESSIONS } from '../../../../../config/constants.js';
import { RULES } from '../../../session-relay/rules-copy/__tests__/rules-fixture.js';
import { HomeRules, type RulesChannel, type UnacknowledgedPut } from '../home-rules.js';
import type { RulesCopyRun, RulesSignerPorts } from '../rules-signer.js';
import { signRulesCopy } from '../rules-signer.js';

const homeKey = generateKeyPairSync('ed25519');
const COMPUTER = 'cmp-otter';
const runId = (n: number) => `01KJXYKJYW4N8QGQ5W4GB6Y${String(n).padStart(3, '0')}`;
const run = (n: number): RulesCopyRun => ({
  computerId: COMPUTER,
  agentId: '01KJXYKJYW4N8QGQ5W4GB6YA01',
  runId: runId(n),
  sessionId: '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b',
  phase: 'turn',
});

/** The ports, with an in-memory version source standing in for the run's row. */
function ports(over: Partial<RulesSignerPorts> = {}) {
  const rows = new Map<string, number>();
  return {
    rows,
    builder: { rules: () => RULES },
    versions: {
      next: (id: string) => {
        const version = (rows.get(id) ?? 0) + 1;
        rows.set(id, version);
        return version;
      },
    },
    lease: { leftMs: () => 300_000 },
    sign: (data: Uint8Array) => sign(null, data, homeKey.privateKey),
    ...over,
  };
}

/** A channel that records each control request and answers with `answer`. */
function channel(answer: (request: unknown) => unknown | RelayError) {
  const sent: { lane?: string; frame: ReturnType<typeof RulesRequestFrameSchema.parse> }[] = [];
  const end: RulesChannel = {
    computerId: COMPUTER,
    sendControl: async (features, encode, parse, lane) => {
      expect(features).toEqual(['rules.copy']);
      const frame = RulesRequestFrameSchema.parse(JSON.parse(encode('c1')!));
      sent.push({ lane, frame });
      const body = answer(frame.request);
      if (body && typeof body === 'object' && 'code' in body) {
        return { ok: false, error: body as RelayError };
      }
      const parsed = parse(body);
      return parsed === null
        ? {
            ok: false,
            error: { status: 502, code: 'bad_answer', message: 'Bad answer.' } as RelayError,
          }
        : { ok: true, body: parsed };
    },
  };
  return { end, sent };
}

const copyOf = (text: string): RulesCopy => {
  const read = readRulesCopy(new TextEncoder().encode(text));
  if (!read.ok) throw new Error(read.reason);
  return read.copy;
};

describe('the rules signer', () => {
  it('builds from the port, raises the version each time, and signs the exact bytes', () => {
    const p = ports();
    const first = signRulesCopy(run(1), p);
    const second = signRulesCopy(run(1), p);
    if (!first.ok || !second.ok) throw new Error('not signed');
    expect([first.value.copy.version, second.value.copy.version]).toEqual([1, 2]);
    expect(first.value.signed.copy.startsWith(AGENT_RULES_LABEL_LINE)).toBe(true);
    expect(first.value.copy.lifeMs).toBe(300_000);
    const bytes = new TextEncoder().encode(first.value.signed.copy);
    const signature = Buffer.from(first.value.signed.signature, 'base64url');
    expect(verify(null, bytes, homeKey.publicKey, signature)).toBe(true);
  });

  it('refuses out loud with no run, no rules, or a copy too large', () => {
    expect(signRulesCopy(run(1), ports({ versions: { next: () => null } }))).toEqual({
      ok: false,
      reason: 'no_run',
    });
    expect(signRulesCopy(run(1), ports({ builder: { rules: () => null } }))).toEqual({
      ok: false,
      reason: 'no_rules',
    });
    const big = {
      ...run(1),
      phase: 'background' as const,
      deadlineMs: 1,
      backgroundWorkIds: Array.from({ length: 64 }, () => 'w'.repeat(200)),
    };
    expect(signRulesCopy(big, ports())).toEqual({ ok: false, reason: 'too_large' });
  });

  it('never signs a copy past its agent’s runner lease, and none without one (W18)', () => {
    const left = { ms: 120_000 };
    const p = ports({ lease: { leftMs: () => left.ms } });
    const short = signRulesCopy(run(1), p);
    expect(short.ok && short.value.copy.lifeMs).toBe(120_000);
    const shorter = signRulesCopy(run(1), p, 60_000);
    expect(shorter.ok && shorter.value.copy.lifeMs).toBe(60_000);
    left.ms = 0;
    expect(signRulesCopy(run(1), p)).toEqual({ ok: false, reason: 'no_runner_lease' });
    // Refused before it took a version.
    expect(p.rows.get(run(1).runId)).toBe(2);
  });
});

describe('putRules and dropRules', () => {
  it('go on the control lane and take only the matching acknowledgement', async () => {
    const home = new HomeRules(ports(), () => 0);
    const ack = channel((request) => ({ runId: (request as { runId: string }).runId, version: 1 }));
    expect(await home.putRules(ack.end, run(1))).toEqual({ ok: true, version: 1 });
    expect(ack.sent[0].lane).toBeUndefined(); // the control lane is sendControl's default
    expect(ack.sent[0].frame.request.op).toBe('rules.put');
    // An answer naming an older version is no acknowledgement of this copy.
    const unacked: UnacknowledgedPut[] = [];
    home.onUnacknowledged((put) => unacked.push(put));
    expect((await home.putRules(ack.end, run(1))).ok).toBe(false);
    expect(unacked).toEqual([
      expect.objectContaining({ computerId: COMPUTER, runId: runId(1), version: 2 }),
    ]);
    expect(await home.dropRules(ack.end, runId(1))).toEqual({
      ok: false,
      error: expect.anything(),
    });
    const dropped = channel((request) => ({ runId: (request as { runId: string }).runId }));
    expect(await home.dropRules(dropped.end, runId(1))).toEqual({ ok: true });
    expect(home.views.live(runId(1))).toBeNull();
  });

  it('tells the hook when the computer refuses a put', async () => {
    const home = new HomeRules(ports(), () => 0);
    const seen: UnacknowledgedPut[] = [];
    home.onUnacknowledged((put) => seen.push(put));
    const refused = { status: 503, code: 'computer_offline', message: 'Away.' } as RelayError;
    await home.putRules(channel(() => refused).end, run(3));
    expect(seen).toEqual([
      { computerId: COMPUTER, runId: runId(3), version: 1, error: refused, stricter: false },
    ]);
  });
});

describe('the home’s view of a copy', () => {
  it('lasts the copy’s life plus the 90-second silence timeout, on the steady clock', async () => {
    let now = 1_000;
    const home = new HomeRules(ports(), () => now);
    await home.putRules(channel(() => ({ runId: runId(1), version: 1 })).end, run(1));
    now = 1_000 + 300_000 + 90_000 - 1;
    expect(home.views.live(runId(1))?.version).toBe(1);
    now += 1;
    expect(home.views.live(runId(1))).toBeNull();
  });
});

describe('an agent leaving a computer (W18)', () => {
  const other = { ...run(3), agentId: '01KJXYKJYW4N8QGQ5W4GB6YA02' };
  const work = {
    ...run(2),
    phase: 'background' as const,
    deadlineMs: 1,
    backgroundWorkIds: ['w1'],
  };

  it.each([true, false])(
    'drops its turns’ and background copies alone (connected: %s)',
    async (connected) => {
      const home = new HomeRules(ports(), () => 0);
      const ack = channel((request) => ({
        runId: (request as { runId: string }).runId,
        version: 1,
      }));
      for (const one of [run(1), work, other]) await home.putRules(ack.end, one);
      const told: unknown[] = [];
      home.onBackground((event) => told.push(event));
      ack.sent.length = 0;
      await home.dropAgent(COMPUTER, run(1).agentId, connected ? ack.end : null);
      expect(ack.sent.map(({ frame }) => frame.request)).toEqual(
        connected ? [1, 2].map((n) => ({ op: 'rules.drop', runId: runId(n) })) : []
      );
      expect(home.views.onComputer(COMPUTER).map((view) => view.run.runId)).toEqual([runId(3)]);
      expect(told).toEqual([
        { kind: 'dropped', computerId: COMPUTER, runId: runId(2), why: 'moved' },
      ]);
    }
  );
});

describe('renewals', () => {
  it('cap at 24 per answer, soonest to end first, and the rest go in the next', async () => {
    let now = 0;
    const home = new HomeRules(ports(), () => now);
    const ack = channel((request) => {
      const put = request as { runId: string; copy: string };
      return { runId: put.runId, version: copyOf(put.copy).version };
    });
    for (let n = 1; n <= 26; n += 1) {
      await home.putRules(ack.end, run(n));
      now += 1;
    }
    const first = home.renewalsFor(COMPUTER);
    expect(first).toHaveLength(COMPUTER_STATUS_MAX_RENEWALS);
    expect(first.map((r) => r.runId)).toEqual(Array.from({ length: 24 }, (_, i) => runId(i + 1)));
    // Each renewal is a new copy: a higher version, a fresh life.
    expect(first.map((r) => copyOf(r.copy).version)).toEqual(Array(24).fill(2));
    now += 30_000;
    const next = home.renewalsFor(COMPUTER);
    expect(next.slice(0, 2).map((r) => r.runId)).toEqual([runId(25), runId(26)]);
    expect(next).toHaveLength(COMPUTER_STATUS_MAX_RENEWALS);
    expect(home.renewalsFor('cmp-other')).toEqual([]);
  });
});

describe('the turn’s end with background work', () => {
  const CEILING = SESSIONS.BACKGROUND_WORK_PARK_CEILING_MS;
  const acking = () =>
    channel((request) => {
      const put = request as { op: string; runId: string; copy?: string };
      return put.op === 'rules.drop'
        ? { runId: put.runId }
        : { runId: put.runId, version: copyOf(put.copy!).version };
    });

  it('signs a background copy naming the items, and drops the copy with none', async () => {
    const now = 10_000;
    const home = new HomeRules(ports(), () => now);
    const ack = acking();
    await home.endTurn(ack.end, run(1), { backgroundWorkIds: ['task-1'], endedAt: now });
    const put = ack.sent[0].frame.request as { op: string; copy: string };
    expect(put.op).toBe('rules.put');
    expect(copyOf(put.copy)).toMatchObject({
      phase: 'background',
      backgroundWorkIds: ['task-1'],
      deadlineMs: CEILING,
      lifeMs: 300_000,
    });
    await home.endTurn(ack.end, run(2), { backgroundWorkIds: [], endedAt: now });
    expect(ack.sent[1].frame.request.op).toBe('rules.drop');
  });

  it('signs whole milliseconds on a steady clock with fractions, as performance.now is', async () => {
    let now = 1_000.25;
    const home = new HomeRules(ports(), () => (now += 0.5));
    const ack = acking();
    await expect(
      home.endTurn(ack.end, run(1), { backgroundWorkIds: ['task-1'] })
    ).resolves.toMatchObject({ ok: true });
    const put = ack.sent[0].frame.request as { copy: string };
    expect(copyOf(put.copy)).toMatchObject({ deadlineMs: CEILING - 1, lifeMs: 300_000 });
  });

  it('renews it while the deadline holds, never past it, and then stops', async () => {
    let now = 0;
    const home = new HomeRules(ports(), () => now);
    await home.endTurn(acking().end, run(1), { backgroundWorkIds: ['task-1'], endedAt: 0 });
    // A status every 4 minutes keeps it renewed, each at the full 5-minute life.
    for (now = 240_000; now <= CEILING - 300_000; now += 240_000) {
      expect(home.renewalsFor(COMPUTER).map((r) => copyOf(r.copy).lifeMs)).toEqual([300_000]);
    }
    now = CEILING - 300_000;
    expect(home.renewalsFor(COMPUTER)).toHaveLength(1);
    now = CEILING - 60_000;
    const late = home.renewalsFor(COMPUTER).map((r) => copyOf(r.copy));
    expect(late).toEqual([
      expect.objectContaining({ phase: 'background', deadlineMs: 60_000, lifeMs: 60_000 }),
    ]);
    // Past the deadline the home signs nothing more, so the copy ends with its life.
    now = CEILING + 1;
    expect(home.renewalsFor(COMPUTER)).toEqual([]);
    expect(home.views.live(runId(1))).toBeNull();
  });

  it('refuses a background copy no turn end signed: nothing is sent, and none is renewed', async () => {
    const home = new HomeRules(ports(), () => 0);
    const ack = acking();
    const background: RulesCopyRun = {
      ...run(1),
      phase: 'background',
      backgroundWorkIds: ['task-1'],
      deadlineMs: CEILING,
    };
    await expect(home.putRules(ack.end, background)).resolves.toEqual({
      ok: false,
      reason: 'no_turn_end',
    });
    expect(ack.sent).toEqual([]);
    expect(home.views.live(runId(1))).toBeNull();

    // A background view the home holds no turn end for is forgotten, never renewed.
    const signed = signRulesCopy(background, ports());
    if (!signed.ok) throw new Error(signed.reason);
    home.views.note(signed.value.copy);
    expect(home.renewalsFor(COMPUTER)).toEqual([]);
    expect(home.views.live(runId(1))).toBeNull();
  });

  it('drops a copy whose turn ended past the deadline already', async () => {
    const home = new HomeRules(ports(), () => CEILING + 1);
    const ack = acking();
    await home.endTurn(ack.end, run(1), { backgroundWorkIds: ['task-1'], endedAt: 0 });
    expect(ack.sent.map((s) => s.frame.request.op)).toEqual(['rules.drop']);
  });
});

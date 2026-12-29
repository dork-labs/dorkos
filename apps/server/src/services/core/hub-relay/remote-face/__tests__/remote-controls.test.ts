/**
 * The remote face's stop and answer (spec `space-computer-contract` §5.2,
 * §6.1; W16): proofs D7 and D13 for the stop, and G12's answer half for the
 * native card.
 *
 * - **D13:** a stop to an away computer is `unconfirmed` at once, the home's
 *   view of the run's copy is forgotten (no renewal), and `rules.drop`, then
 *   `turn.stop`, go when the computer is back.
 * - **D7:** a stop lost to a drop is `unconfirmed`, and `turn.stop` goes again
 *   when the computer is back; its answer is not a second receipt.
 * - **G12:** one `turn.answer` per card, bound to its digest, a one-time yes
 *   or no; a reused, expired, another boot's or never-carded ask (a DorkOS
 *   tool's) sends nothing.
 */
import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { CAPABILITY_APPROVAL_HOLD_CAP_MS } from '@dorkos/shared/constants';
import type { RelayError } from '@dorkos/shared/session-relay';
import type { ComputerReportRuns } from '../../computer-status/computer-reports.js';
import { NativeCards } from '../../native-cards/native-cards.js';
import { HomeRules, type RulesChannel } from '../../rules-copy/home-rules.js';
import { AGENT, RULES } from '../../../session-relay/rules-copy/__tests__/rules-fixture.js';
import { RemoteComputerFace } from '../remote-face.js';
import type { KeptAnswer } from '../native-answer.js';
import { PendingAnswers } from '../../../../runs/wire-receipts/pending-answers.js';

const RUN = '01KJXYKJYW4N8QGQ5W4GB6YR01';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';
const HOST = '01KJXYKJYW4N8QGQ5W4GB6YH01';
const SESSION = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
const COPY = {
  computerId: 'computer-1',
  agentId: AGENT,
  runId: RUN,
  sessionId: SESSION,
  phase: 'turn',
} as const;
const DROPPED: RelayError = { status: 503, code: 'internal', message: 'Not connected.' };
const { privateKey } = generateKeyPairSync('ed25519');

/** A status of this boot, holding the run, with the given asks. */
const status = (asks: ComputerReportRuns['asks'] = []): ComputerReportRuns => ({
  bootId: BOOT,
  held: [{ runId: RUN, rulesVersion: 1 }],
  owed: [],
  owedMore: false,
  chats: [],
  facts: [],
  factsMore: false,
  asks,
  runtimes: [],
  outboxFull: false,
});

/** The computer's end: each request it got, answered as `answer` says, or dropped. */
function computerEnd(answer: (request: { op: string }) => unknown | RelayError) {
  const got: { op: string; [key: string]: unknown }[] = [];
  const channel: RulesChannel = {
    computerId: 'computer-1',
    async sendControl(_features, encode, parse) {
      const text = encode('c1');
      if (text === null) return { ok: false, error: { status: 413, code: 'invalid', message: '' } };
      const { request } = JSON.parse(text) as { request: { op: string } };
      got.push(request);
      const body = answer(request);
      if (body && typeof body === 'object' && 'status' in body) {
        return { ok: false, error: body as RelayError };
      }
      return { ok: true, body: parse(body) };
    },
  };
  return { channel, got };
}

/** An answer that acknowledges a rules request, and answers every other as given. */
const acking = (other: unknown) => (request: { op: string; runId?: string; copy?: string }) =>
  request.op === 'rules.put' || request.op === 'rules.drop'
    ? request.op === 'rules.put'
      ? { runId: RUN, version: 1 }
      : { runId: RUN }
    : other;

/** A face over a channel that is up or away, with real rules copies and native cards. */
function faceOn(state: { channel: RulesChannel | null; latest: ComputerReportRuns | null }) {
  let now = 0;
  const rules = new HomeRules(
    {
      builder: { rules: () => RULES },
      versions: { next: () => 1 },
      lease: { leftMs: () => 300_000 },
      sign: (data) => sign(null, data, privateKey),
    },
    () => now
  );
  const cards = new NativeCards(
    () => now,
    (name) => name.startsWith('mcp__dorkos__')
  );
  const kept = new PendingAnswers(createTestDb());
  const unused: KeptAnswer[] = [];
  const face = new RemoteComputerFace({
    channel: () => state.channel,
    latest: () => state.latest,
    rules,
    hostId: () => HOST,
    cards: () => cards,
    kept: () => kept,
    unused: (answer) => unused.push(answer),
  });
  return { face, rules, cards, kept, unused, advance: (ms: number) => (now += ms) };
}

describe('the per-run stop (D7, D13)', () => {
  it('answers the computer’s receipt for a stop it sent', async () => {
    const { channel, got } = computerEnd(() => ({ outcome: 'closed', runtime: 'claude-code' }));
    const { face } = faceOn({ channel, latest: status() });
    await expect(face.stop(RUN)).resolves.toEqual({ outcome: 'closed', runtime: 'claude-code' });
    await expect(face.stop(RUN, 'task-1')).resolves.toMatchObject({ outcome: 'closed' });
    expect(got).toEqual([
      { op: 'turn.stop', runId: RUN },
      { op: 'turn.stop', runId: RUN, backgroundWorkId: 'task-1' },
    ]);
  });

  it('D13: is unconfirmed at once while away, renews nothing, and drops the copy and stops the turn on return', async () => {
    const state: { channel: RulesChannel | null; latest: ComputerReportRuns | null } = {
      channel: null,
      latest: status(),
    };
    const { face, rules } = faceOn(state);
    const up = computerEnd(acking({ outcome: 'closed', runtime: 'claude-code' }));
    await rules.putRules(up.channel, COPY);
    expect(rules.renewalsFor('computer-1')).toHaveLength(1);
    await expect(face.stop(RUN)).resolves.toEqual({ outcome: 'unconfirmed', runtime: 'unknown' });
    expect(rules.renewalsFor('computer-1')).toEqual([]);
    state.channel = up.channel;
    up.got.length = 0;
    await face.statusApplied();
    const both = [
      { op: 'rules.drop', runId: RUN },
      { op: 'turn.stop', runId: RUN },
    ];
    expect(up.got).toEqual(both);
    await face.statusApplied();
    expect(up.got).toEqual(both);
  });

  it.each(['the stop', 'the stop sent again'])(
    'O9: renews nothing and drops the copy once the computer can’t confirm %s',
    async (which) => {
      const unconfirmed = { outcome: 'unconfirmed', runtime: 'claude-code' };
      const { channel, got } = computerEnd(acking(unconfirmed) as never);
      let drop = which !== 'the stop';
      const { face, rules } = faceOn({
        channel: {
          computerId: channel.computerId,
          sendControl: (features, encode, parse) =>
            drop
              ? Promise.resolve({ ok: false, error: DROPPED })
              : channel.sendControl(features, encode, parse),
        },
        latest: status(),
      });
      await rules.putRules(channel, COPY);
      await expect(face.stop(RUN, 'task-1')).resolves.toMatchObject({ outcome: 'unconfirmed' });
      expect(rules.renewalsFor('computer-1')).toHaveLength(1);
      await expect(face.stop(RUN)).resolves.toMatchObject({ outcome: 'unconfirmed' });
      if (drop) {
        drop = false;
        await face.statusApplied();
      }
      expect(rules.renewalsFor('computer-1')).toEqual([]);
      await face.statusApplied();
      // Its rules go, then the stop once more (W18); a second one it can't confirm owes nothing.
      expect(got.slice(-2)).toEqual([
        { op: 'rules.drop', runId: RUN },
        { op: 'turn.stop', runId: RUN },
      ]);
      const sent = got.length;
      await face.statusApplied();
      expect(got).toHaveLength(sent);
    }
  );

  it('D7: a stop lost to a drop is unconfirmed, and sent again once the computer is back', async () => {
    let drop = true;
    const { channel, got } = computerEnd(
      acking({ outcome: 'closed', runtime: 'claude-code' }) as never
    );
    const flaky: RulesChannel = {
      computerId: channel.computerId,
      sendControl: (features, encode, parse) =>
        drop
          ? Promise.resolve({ ok: false, error: DROPPED })
          : channel.sendControl(features, encode, parse),
    };
    const { face } = faceOn({ channel: flaky, latest: status() });
    await expect(face.stop(RUN)).resolves.toMatchObject({ outcome: 'unconfirmed' });
    drop = false;
    await face.statusApplied();
    expect(got).toEqual([{ op: 'turn.stop', runId: RUN }]);
    await face.statusApplied();
    expect(got).toHaveLength(1);
  });

  it('keeps an owed stop while the computer only owes facts about the run', async () => {
    const { channel, got } = computerEnd(acking({ outcome: 'closed', runtime: 'claude-code' }));
    const state = { channel: null as RulesChannel | null, latest: status() };
    const { face } = faceOn(state);
    await face.stop(RUN);
    state.channel = channel;
    state.latest = { ...status(), held: [], owed: [RUN] };
    await face.statusApplied();
    state.latest = { ...status(), held: [], owedMore: true };
    await face.statusApplied();
    expect(got).toEqual([]);
    state.latest = status();
    await face.statusApplied();
    expect(got.map((request) => request.op)).toEqual(['rules.drop', 'turn.stop']);
  });

  it('owes nothing for a run the computer no longer holds, or the face let go', async () => {
    const { channel, got } = computerEnd(acking({ outcome: 'closed', runtime: 'claude-code' }));
    const state = { channel: null as RulesChannel | null, latest: status() };
    const { face } = faceOn(state);
    await face.stop(RUN);
    face.release(RUN);
    state.channel = channel;
    await face.statusApplied();
    expect(got).toEqual([]);
  });
});

describe('the answer to a native card (G12, W16’s half)', () => {
  const ask = { runId: RUN, askId: 'toolu_1' };
  const offer = (cards: NativeCards, toolName = 'Bash', bootId = BOOT) =>
    cards.offer({
      hostId: HOST,
      bootId,
      askId: 'toolu_1',
      toolName,
      input: '{"command":"ls"}',
      runtime: 'claude-code',
      computerName: 'Build box',
    });
  const yes = { kind: 'tool', approved: true, alwaysAllow: true, answeredBy: 'Sam' } as const;

  it('reaches the computer once, bound to the card’s digest, one time only', async () => {
    const { channel, got } = computerEnd(() => ({ ok: true }));
    const { face, cards } = faceOn({ channel, latest: status([ask]) });
    offer(cards);
    cards.statusApplied(HOST, BOOT, status([ask]));
    const digest = cards.card({ hostId: HOST, bootId: BOOT, ...ask })!.digest;
    await expect(face.answer(RUN, 'toolu_1', yes)).resolves.toBe(true);
    // Reused: the card is spent, nothing more is sent.
    await expect(face.answer(RUN, 'toolu_1', yes)).resolves.toBe(false);
    expect(got).toEqual([
      {
        op: 'turn.answer',
        runId: RUN,
        askId: 'toolu_1',
        inputDigest: digest,
        response: { kind: 'tool', approved: true },
      },
    ]);
  });

  it('sends nothing for an expired card, another boot’s, a DorkOS tool’s, or one never carded', async () => {
    const { channel, got } = computerEnd(() => ({ ok: true }));
    const expired = faceOn({ channel, latest: status([ask]) });
    offer(expired.cards);
    expired.cards.statusApplied(HOST, BOOT, status([ask]));
    expired.advance(CAPABILITY_APPROVAL_HOLD_CAP_MS);
    await expect(expired.face.answer(RUN, 'toolu_1', yes)).resolves.toBe(false);

    const otherBoot = faceOn({ channel, latest: { ...status([ask]), bootId: RUN } });
    offer(otherBoot.cards);
    otherBoot.cards.statusApplied(HOST, BOOT, status([ask]));
    await expect(otherBoot.face.answer(RUN, 'toolu_1', yes)).resolves.toBe(false);

    const dorkos = faceOn({ channel, latest: status([ask]) });
    offer(dorkos.cards, 'mcp__dorkos__create_agent');
    dorkos.cards.statusApplied(HOST, BOOT, status([ask]));
    await expect(dorkos.face.answer(RUN, 'toolu_1', yes)).resolves.toBe(false);

    const never = faceOn({ channel, latest: status([ask]) });
    await expect(never.face.answer(RUN, 'toolu_1', yes)).resolves.toBe(false);
    expect(got).toEqual([]);
  });

  it('refuses an answer it cannot keep, and keeps the card so it can be answered again', async () => {
    const { channel, got } = computerEnd(() => ({ ok: true }));
    const { face, cards, kept } = faceOn({ channel, latest: status([ask]) });
    offer(cards);
    cards.statusApplied(HOST, BOOT, status([ask]));
    const keep = vi.spyOn(kept, 'keep').mockImplementation(() => {
      throw new Error('database is locked');
    });
    await expect(face.answer(RUN, 'toolu_1', yes)).resolves.toBe(false);
    expect(got).toEqual([]);
    keep.mockRestore();
    await expect(face.answer(RUN, 'toolu_1', yes)).resolves.toBe(true);
    expect(got).toHaveLength(1);
  });

  it('refuses a question or a form: only an approval is carded', async () => {
    const { channel, got } = computerEnd(() => ({ ok: true }));
    const { face, cards } = faceOn({ channel, latest: status([ask]) });
    offer(cards);
    cards.statusApplied(HOST, BOOT, status([ask]));
    const question = { kind: 'question', answers: { q: 'a' } } as const;
    await expect(face.answer(RUN, 'toolu_1', question)).resolves.toBe(false);
    expect(got).toEqual([]);
  });
});

describe('an answer the computer has not had yet (D19, D8)', () => {
  const ask = { runId: RUN, askId: 'toolu_1' };
  const yes = { kind: 'tool', approved: true } as const;
  const carded = (cards: NativeCards) => {
    cards.offer({
      hostId: HOST,
      bootId: BOOT,
      askId: 'toolu_1',
      toolName: 'Bash',
      input: '{"command":"ls"}',
      runtime: 'claude-code',
      computerName: 'Build box',
    });
    cards.statusApplied(HOST, BOOT, status([ask]));
  };

  it('D19: given while away, is kept and delivered once when the computer is back', async () => {
    const { channel, got } = computerEnd(() => ({ ok: true }));
    const state = { channel: null as RulesChannel | null, latest: status([ask]) };
    const { face, cards, kept } = faceOn(state);
    carded(cards);
    await expect(face.answer(RUN, 'toolu_1', yes)).resolves.toBe(true);
    expect(kept.of(HOST)).toHaveLength(1);
    state.channel = channel;
    await face.statusApplied();
    await face.statusApplied();
    expect(got.map((request) => request.op)).toEqual(['turn.answer']);
    expect(kept.of(HOST)).toEqual([]);
    // Spent: a second answer to the same ask is refused.
    await expect(face.answer(RUN, 'toolu_1', yes)).resolves.toBe(false);
  });

  it('D19: after the computer restarted, is never sent and the person is told', async () => {
    const { channel, got } = computerEnd(() => ({ ok: true }));
    const state = { channel: null as RulesChannel | null, latest: status([ask]) };
    const { face, cards, kept, unused } = faceOn(state);
    carded(cards);
    await face.answer(RUN, 'toolu_1', yes);
    state.channel = channel;
    state.latest = { ...status([]), bootId: '01KJXYKJYW4N8QGQ5W4GB6YB02', held: [] };
    await face.statusApplied();
    expect(got).toEqual([]);
    expect(kept.of(HOST)).toEqual([]);
    expect(unused).toEqual([expect.objectContaining({ runId: RUN, askId: 'toolu_1' })]);
  });

  it('D8: lost to a drop, is sent again once with the computer’s next status, then no more', async () => {
    let drop = true;
    const { channel, got } = computerEnd(() => ({ ok: true }));
    const flaky: RulesChannel = {
      computerId: channel.computerId,
      sendControl: (features, encode, parse) => {
        if (!drop) return channel.sendControl(features, encode, parse);
        encode('c1');
        return Promise.resolve({ ok: false, error: DROPPED });
      },
    };
    const { face, cards, kept } = faceOn({ channel: flaky, latest: status([ask]) });
    carded(cards);
    await expect(face.answer(RUN, 'toolu_1', yes)).resolves.toBe(true);
    expect(kept.of(HOST)).toHaveLength(1);
    drop = false;
    await Promise.all([face.statusApplied(), face.statusApplied()]);
    await face.statusApplied();
    expect(got.map((request) => request.op)).toEqual(['turn.answer']);
    expect(kept.of(HOST)).toEqual([]);
  });

  it('drops a kept answer whose ask the computer no longer lists', async () => {
    const { channel, got } = computerEnd(() => ({ ok: true }));
    const state = { channel: null as RulesChannel | null, latest: status([ask]) };
    const { face, cards, kept } = faceOn(state);
    carded(cards);
    await face.answer(RUN, 'toolu_1', yes);
    state.channel = channel;
    state.latest = status([]);
    await face.statusApplied();
    expect(got).toEqual([]);
    expect(kept.of(HOST)).toEqual([]);
  });
});

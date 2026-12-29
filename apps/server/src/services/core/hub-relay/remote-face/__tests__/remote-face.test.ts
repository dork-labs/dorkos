/**
 * The remote computer face (spec `space-computer-contract` §6.1, §5.2; W15):
 * the copy goes first and the start follows; a start that may have reached
 * the computer is never answered as not sent; and liveness is read from the
 * computer's latest status, unknown whenever the home cannot tell.
 */
import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { RelayError } from '@dorkos/shared/session-relay';
import type { ComputerReportRuns } from '../../computer-status/computer-reports.js';
import { HomeRules, type RulesChannel } from '../../rules-copy/home-rules.js';
import { AGENT, RULES } from '../../../session-relay/rules-copy/__tests__/rules-fixture.js';
import { ComputerFaces } from '../computer-faces.js';
import { RemoteComputerFace, type RemoteStart } from '../remote-face.js';
import { RELAY_TIMED_OUT } from '../../relay-call-errors.js';
import { NO_CARDS, ackedRules } from './face-deps.js';

const RUN = '01KJXYKJYW4N8QGQ5W4GB6YR01';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';
const SESSION = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
const OFFLINE: RelayError = { status: 503, code: 'internal', message: 'Not connected.' };
const { privateKey } = generateKeyPairSync('ed25519');

/** The start the handler hands over. */
const START: RemoteStart = {
  request: {
    runId: RUN,
    attempt: 1,
    sessionId: SESSION,
    agentId: AGENT,
    content: 'Summarise the open pull requests.',
    origin: { kind: 'resume' },
    wireOrigin: 'chat',
    tier: 'owner',
  },
  promptFacts: { tasksEnabled: false, relayEnabled: false, memoryBenched: false },
  blocks: async () => ({ unmarkedTurnClause: 'carries no outsider mark' }),
  copy: { computerId: 'computer-1', agentId: AGENT, runId: RUN, sessionId: SESSION, phase: 'turn' },
};

/** A computer's connection that answers each op as told, and keeps what was sent. */
function channelAnswering(answers: { put?: RelayError; start?: RelayError | unknown }) {
  const sent: string[] = [];
  const channel: RulesChannel = {
    computerId: 'computer-1',
    async sendControl(_features, encode, parse) {
      const frame = JSON.parse(encode('c1')!) as { request: { op: string; runId?: string } };
      sent.push(frame.request.op);
      const told = frame.request.op === 'rules.put' ? answers.put : answers.start;
      if (told && typeof told === 'object' && 'status' in told) {
        return { ok: false, error: told as RelayError };
      }
      const body = frame.request.op === 'rules.put' ? { runId: RUN, version: 1 } : told;
      return { ok: true, body: parse(body) };
    },
  };
  return { channel, sent };
}

/** A face over one channel and status. */
function faceOver(channel: RulesChannel | null, latest: ComputerReportRuns | null = null) {
  const rules = new HomeRules({
    builder: { rules: () => RULES },
    versions: { next: () => 1 },
    lease: { leftMs: () => 300_000 },
    sign: (data) => sign(null, data, privateKey),
  });
  return new RemoteComputerFace({
    channel: () => channel,
    latest: () => latest,
    rules: Object.assign(rules, { resendUnacknowledged: async () => {} }),
    ...NO_CARDS,
  });
}

/** A status of this boot. */
const status = (over: Partial<ComputerReportRuns> = {}): ComputerReportRuns => ({
  bootId: BOOT,
  held: [],
  owed: [],
  owedMore: false,
  chats: [],
  facts: [],
  factsMore: false,
  asks: [],
  runtimes: [],
  outboxFull: false,
  ...over,
});

describe('RemoteComputerFace.start', () => {
  it('sends the copy, then the whole start, and answers what the computer answered', async () => {
    const { channel, sent } = channelAnswering({ start: { accepted: true } });
    const face = faceOver(channel, status());
    await expect(face.start(START)).resolves.toEqual({
      kind: 'answered',
      answer: { accepted: true },
    });
    expect(sent).toEqual(['rules.put', 'turn.start']);
    expect(face.holds(RUN)).toBe(true);
    expect(face.withdraw(RUN)).toBe(false);
  });

  it('sends no start when the copy was not acknowledged, and does not hold the run', async () => {
    const { channel, sent } = channelAnswering({ put: OFFLINE });
    const face = faceOver(channel);
    await expect(face.start(START)).resolves.toMatchObject({
      kind: 'not_sent',
      why: 'rules_refused',
    });
    expect(sent).toEqual(['rules.put']);
    expect(face.holds(RUN)).toBe(false);
    expect(face.withdraw(RUN)).toBe(true);
  });

  it('answers no answer, never not sent, once the start may have reached the computer', async () => {
    const { channel } = channelAnswering({ start: OFFLINE });
    const face = faceOver(channel);
    // The connection ended with it, so it is not still on its way (W20).
    const over = { kind: 'no_answer', error: OFFLINE, settled: true };
    await expect(face.start(START)).resolves.toEqual(over);
    // One that got no answer in time may arrive yet.
    const slow = faceOver(channelAnswering({ start: RELAY_TIMED_OUT }).channel);
    await expect(slow.start(START)).resolves.toEqual({ kind: 'no_answer', error: RELAY_TIMED_OUT });
    expect(face.holds(RUN)).toBe(true);
    face.release(RUN);
    expect(face.holds(RUN)).toBe(false);
  });

  it('sends nothing to a computer that is away, or a start that does not fit', async () => {
    await expect(faceOver(null).start(START)).resolves.toEqual({
      kind: 'not_sent',
      why: 'computer_away',
    });
    const { channel, sent } = channelAnswering({});
    const huge = { ...START, request: { ...START.request, content: '界'.repeat(190_000) } };
    await expect(faceOver(channel).start(huge)).resolves.toEqual({
      kind: 'not_sent',
      why: 'too_large',
    });
    expect(sent).toEqual([]);
  });
});

describe('RemoteComputerFace.isLive', () => {
  it('is live when held, unknown when away, owed or of another boot, and not live otherwise', async () => {
    const { channel } = channelAnswering({ start: { accepted: true } });
    expect(faceOver(channel, status({ held: [{ runId: RUN, rulesVersion: 1 }] })).isLive(RUN)).toBe(
      'live'
    );
    expect(faceOver(null, status()).isLive(RUN)).toBe('unknown');
    expect(faceOver(channel, status({ owed: [RUN] })).isLive(RUN)).toBe('unknown');
    expect(faceOver(channel, status()).isLive(RUN)).toBe('not_live');

    let latest = status();
    const face = new RemoteComputerFace({
      channel: () => channel,
      latest: () => latest,
      rules: ackedRules(),
      ...NO_CARDS,
    });
    await face.start(START);
    latest = status({ bootId: '01KJXYKJYW4N8QGQ5W4GB6YB02' });
    expect(face.isLive(RUN)).toBe('unknown');
  });

  it('D14: answers unknown while its computer redials, then live, and knows a run’s boot after a home restart', () => {
    const { channel } = channelAnswering({ start: { accepted: true } });
    let up: typeof channel | null = null;
    let latest = status();
    // A face that never sent the run: this home restarted since.
    const face = new RemoteComputerFace({
      channel: () => up,
      latest: () => latest,
      rules: ackedRules(),
      ...NO_CARDS,
    });
    const ownerBoot = latest.bootId;
    expect(face.isLive(RUN, ownerBoot)).toBe('unknown');
    up = channel;
    latest = status({ held: [{ runId: RUN, rulesVersion: 1 }] });
    expect(face.isLive(RUN, ownerBoot)).toBe('live');
    // The computer restarted: its earlier boot's run is awaiting it, never not live.
    latest = status({ bootId: '01KJXYKJYW4N8QGQ5W4GB6YB02' });
    expect(face.isLive(RUN, ownerBoot)).toBe('unknown');
  });
});

describe('ComputerFaces', () => {
  it('gives this Mac’s face for no computer or its own, and one kept face per other computer', () => {
    const mac = { name: 'this mac' };
    const faces = new ComputerFaces(
      () => mac,
      () => 'own-computer',
      () => ({
        channel: () => null,
        latest: () => null,
        rules: ackedRules(),
        ...NO_CARDS,
      })
    );
    expect(faces.for(null)).toEqual({ kind: 'mac', face: mac });
    expect(faces.for('own-computer')).toEqual({ kind: 'mac', face: mac });
    const first = faces.for('computer-1');
    expect(first).toMatchObject({ kind: 'remote', computerId: 'computer-1' });
    expect(faces.for('computer-1')?.face).toBe(first?.face);
  });
});

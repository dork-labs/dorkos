/**
 * Tier A, composer words that have no row yet (spec `turns-survive-restarts`
 * §3.7, T6d, DOR-5505; §8 K16 to K18). A message from the web that waits for a
 * slot keeps its words in its own `start_turn` until its queue row exists, so a
 * kill while it waits loses nothing; a beat and a relay delivery keep theirs in
 * the process only, as before, and a kill still loses their start. A chat
 * message that opened a new direct chat, killed while running, is continued
 * and its continuation runs.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StartTurnInput } from '@dorkos/shared/turn-port';
import { READ_ONLY_LEVEL } from '@dorkos/shared/permission-semantics';
import { continuationWords } from '../recovery/continue-after-restart.js';
import { createRunRecord } from '../index.js';
import {
  setQueuedChatCeilingResolver,
  setQueuedChatHoldResolver,
  setQueuedChatWordsResolver,
} from '../../session/message-dispatcher.js';
import {
  AGENT,
  DEAD_EPOCH,
  boot,
  deadBoot,
  h,
  kill,
  pass,
  runningRun,
  setUpHarness,
  tearDownHarness,
} from './restart-harness.js';

beforeEach(async () => {
  await setUpHarness();
});

afterEach(async () => {
  await tearDownHarness();
});

/** A run's first `start_turn` payload, as stored. */
function startPayload(runId: string): Record<string, unknown> {
  return h.record!.effects.byKey(`start:${runId}:1`)?.payload as Record<string, unknown>;
}

/** A message that opens a chat from the web, as the relay hands it. */
function fromTheWeb(content: string): StartTurnInput {
  return {
    sessionId: h.sessionId,
    content,
    origin: { kind: 'session-relay', newChat: true },
    tier: 'owner',
    cwd: AGENT.home,
    agentId: AGENT.id,
  };
}

describe('K16: a message from the web that waits for a slot survives a kill', () => {
  it('runs once after the restart, with the words it was sent, and its start keeps none after', async () => {
    // Purpose: fails if a waiting web message's words live only in memory (DOR-5505).
    // The boot that dies: every web slot taken, so admission holds the message.
    const dying = createRunRecord(h.db, {
      epoch: DEAD_EPOCH,
      now: () => h.now,
      ownerHolds: () => true,
      admission: { admit: () => ({ wait: 'machine_full' }) },
    });
    const answer = await dying.handOver(fromTheWeb('from my phone: book the venue'));
    expect(answer).toMatchObject({ kind: 'waiting', waitReason: 'machine_full' });
    const { runId } = answer;
    expect(dying.effects.byKey(`start:${runId}:1`)?.payload).toMatchObject({
      content: 'from my phone: book the venue',
    });

    kill();
    boot();
    // Recovery decides nothing new: a waiting run with an open start is kept.
    expect(h.record!.store.get(runId)).toMatchObject({ status: 'queued' });
    await pass();
    expect(h.answered).toEqual(['from my phone: book the venue']);
    expect(h.record!.store.get(runId)).toMatchObject({ ending: 'completed' });
    expect(h.record!.store.get(runId)?.queueMessageId).toBe(runId);
    const payload = startPayload(runId);
    expect(payload).not.toHaveProperty('content');
    expect(payload).not.toHaveProperty('seedContext');
    expect(payload).toMatchObject({ tier: 'owner', cwd: AGENT.home });

    // Once: another restart starts nothing again.
    kill();
    boot();
    await pass();
    expect(h.answered).toEqual(['from my phone: book the venue']);
  });
});

describe('K17: words no composer holds are still lost with the process', () => {
  it.each([
    ['a heartbeat’s beat', { kind: 'heartbeat' }],
    ['a relay delivery', { kind: 'relay-binding' }],
  ] as const)('%s killed before it starts ends start_lost', async (_name, origin) => {
    const dying = deadBoot();
    const { runId } = dying.port.start({
      sessionId: h.sessionId,
      cwd: AGENT.home,
      content: 'words this process held',
      origin,
      tier: 'owner',
    });
    expect(dying.effects.byKey(`start:${runId}:1`)?.payload).not.toHaveProperty('content');
    kill();
    boot();
    await pass();
    expect(h.record!.store.get(runId)).toMatchObject({
      status: 'cancelled',
      endingDetail: { cancelledBecause: 'start_lost' },
    });
    expect(h.answered).toEqual([]);
  });
});

describe('K18: a chat message that opened a new direct chat, killed while running', () => {
  it('is continued, the continuation runs to completed, and carries no birth record', async () => {
    // Purpose: fails if a continuation only looks right and never runs (K4's form).
    const sender = '6f0f3c1e-0000-4000-8000-00000000c4a7';
    const dying = deadBoot();
    const run = runningRun(dying.store, {
      origin: { kind: 'chat-message' },
      askedByRef: `dork:chat:${sender}`,
    });
    const newDirectChat = {
      receiptId: 'receipt-1',
      fromSessionId: sender,
      fromAgentPath: '/agents/asking',
      allocationCreatedAt: '2026-11-28T10:00:00.000Z',
      targetAgent: { id: AGENT.id, path: AGENT.home },
    };
    dying.effects.insert({
      kind: 'start_turn',
      key: `start:${run.id}:${run.attempt}`,
      runId: run.id,
      payload: { tier: 'teammate', newDirectChat, seedContext: 'Opened by Ana.' },
      delivery: 'repeatable',
      notAfter: null,
    });
    kill();
    boot();
    await pass();

    const [continuation, ...more] = h
      .record!.store.listForChat(h.sessionId)
      .filter((r) => r.continuesRunId === run.id);
    expect(more).toEqual([]);
    expect(continuation).toMatchObject({
      attempt: 2,
      origin: { kind: 'chat-message' },
      status: 'ended',
      ending: 'completed',
    });
    expect(h.answered).toEqual([continuationWords([])]);
    const carried = h.record!.effects.byKey(`start:${continuation!.id}:2`)?.payload;
    expect(carried).toMatchObject({ tier: 'teammate' });
    for (const never of ['newDirectChat', 'seedContext', 'content']) {
      expect(carried).not.toHaveProperty(never);
    }
    // The dead run ended: its own start keeps no seed context either.
    expect(startPayload(run.id)).not.toHaveProperty('seedContext');
  });
  it('keeps the limits its sender carried: the teammate bound, the outsider mark and the note', async () => {
    // Purpose: fails if a continuation drops what the sender's receipt keeps (Security on #4653).
    const sender = '6f0f3c1e-0000-4000-8000-00000000c4a8';
    const dying = deadBoot();
    const run = runningRun(dying.store, {
      origin: { kind: 'chat-message' },
      askedByRef: `dork:chat:${sender}`,
    });
    // The receipt is kept under the first run's id; nothing answers for any other.
    setQueuedChatCeilingResolver((id) => (id === run.id ? READ_ONLY_LEVEL : undefined));
    setQueuedChatHoldResolver((id) => id === run.id);
    setQueuedChatWordsResolver((id) => id === run.id);
    kill();
    boot();
    await pass();

    const [continuation] = h
      .record!.store.listForChat(h.sessionId)
      .filter((r) => r.continuesRunId === run.id);
    expect(continuation).toMatchObject({ attempt: 2, status: 'ended', ending: 'completed' });
    const opts = h.inner.sendMessage.mock.calls.at(-1)?.[2];
    expect(opts?.permissionCeiling).toEqual(READ_ONLY_LEVEL);
    expect(opts?.carriedMarks).toEqual({ outsider: true });
  });
});

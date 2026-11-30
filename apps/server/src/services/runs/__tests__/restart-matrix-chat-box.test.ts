/**
 * Tier A, the chat box through the port (spec `turns-survive-restarts` §3.8,
 * T6c, DOR-5510; §8 K20, K21). An agent's message on the chat box that waits
 * for a slot keeps its words in its own start, so a kill while it waits loses
 * nothing and it runs once. A chat-box run killed while running is continued,
 * and its continuation runs, carrying none of the chat box's details.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StartTurnInput } from '@dorkos/shared/turn-port';
import { carriedStartOf, continuationWords } from '../recovery/continue-after-restart.js';
import { createRunRecord } from '../index.js';
import { registerClaudeCodeFacts } from '../../../startup/register-claude-code-facts.js';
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

// What startup registers (DOR-4928): unregistered, the place rule refuses every
// folder an agent names, its own home included.
registerClaudeCodeFacts();

beforeEach(async () => {
  await setUpHarness();
});

afterEach(async () => {
  await tearDownHarness();
});

const WINDOW = 'web-0b5d6e7f-0000-4000-8000-0000000000aa';

/** A run's first `start_turn` payload, as stored. */
function startPayload(runId: string, attempt = 1): Record<string, unknown> {
  return h.record!.effects.byKey(`start:${runId}:${attempt}`)?.payload as Record<string, unknown>;
}

/** An agent's message by the chat box, as the route hands it over. */
function agentByChatBox(content: string): StartTurnInput {
  return {
    sessionId: h.sessionId,
    content,
    origin: { kind: 'agent-launch' },
    tier: 'owner',
    cwd: AGENT.home,
    agentId: AGENT.id,
    launcher: { kind: 'agent', agentPath: AGENT.home },
    chatBox: {
      window: WINDOW,
      disposition: 'queue',
      clientContext: JSON.stringify({ queued: false }),
    },
  };
}

describe('K20: an agent’s chat box message that waits for a slot survives a kill', () => {
  it('runs once after the restart, with the words it was sent, and its start keeps none after', async () => {
    // Purpose: fails if a waiting chat box message's words live only in memory (DOR-5510).
    const dying = createRunRecord(h.db, {
      epoch: DEAD_EPOCH,
      now: () => h.now,
      ownerHolds: () => true,
      admission: { admit: () => ({ wait: 'machine_full' }) },
    });
    const answer = await dying.handOver(agentByChatBox('run the checks before the release'));
    expect(answer).toMatchObject({ kind: 'waiting', waitReason: 'machine_full' });
    const { runId } = answer;
    expect(dying.effects.byKey(`start:${runId}:1`)?.payload).toMatchObject({
      content: 'run the checks before the release',
      chatBox: { window: WINDOW },
    });

    kill();
    boot();
    expect(h.record!.store.get(runId)).toMatchObject({ status: 'queued' });
    await pass();
    await pass();
    expect(h.answered).toEqual(['run the checks before the release']);
    expect(h.record!.store.get(runId)).toMatchObject({ ending: 'completed' });
    const payload = startPayload(runId);
    for (const never of ['content', 'seedContext', 'chatBox']) {
      expect(payload).not.toHaveProperty(never);
    }
    expect(payload).toMatchObject({ tier: 'owner', cwd: AGENT.home });

    kill();
    boot();
    await pass();
    expect(h.answered).toEqual(['run the checks before the release']);
  });
});

describe('K21: a chat box run killed while running', () => {
  it.each([
    ['a person’s', { kind: 'interactive' }],
    ['an agent’s', { kind: 'agent-launch' }],
  ] as const)(
    '%s is continued; the continuation runs to completed and carries no chat box',
    async (_who, origin) => {
      // Purpose: fails if a continuation only looks right and never runs (K4's form).
      const dying = deadBoot();
      const run = runningRun(dying.store, { origin });
      dying.effects.insert({
        kind: 'start_turn',
        key: `start:${run.id}:${run.attempt}`,
        runId: run.id,
        payload: {
          tier: 'owner',
          cwd: AGENT.home,
          chatBox: { window: WINDOW, disposition: 'queue' },
        },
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
        origin,
        status: 'ended',
        ending: 'completed',
      });
      expect(h.answered).toEqual([continuationWords([])]);
      expect(startPayload(continuation!.id, 2)).not.toHaveProperty('chatBox');
      // The ended run's own start keeps none either.
      expect(startPayload(run.id)).not.toHaveProperty('chatBox');
    }
  );
  it('a continuation drops the chat box even from a start that still holds one', () => {
    const dying = deadBoot();
    const run = runningRun(dying.store, { origin: { kind: 'interactive' } });
    dying.effects.insert({
      kind: 'start_turn',
      key: `start:${run.id}:${run.attempt}`,
      runId: run.id,
      payload: { tier: 'owner', chatBox: { window: WINDOW } },
      delivery: 'repeatable',
      notAfter: null,
    });
    expect(dying.effects.byKey(`start:${run.id}:1`)?.payload).toHaveProperty('chatBox');
    expect(carriedStartOf(run, dying.effects)).toEqual({ tier: 'owner' });
  });
});

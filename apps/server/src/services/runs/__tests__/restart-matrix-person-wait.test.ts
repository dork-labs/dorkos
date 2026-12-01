/**
 * K6 through the real dispatcher (spec `turns-survive-restarts` §7.3, §8;
 * DOR-5602): a turn that waits on a person when the process dies is decided
 * `waited_on_you`, from what its own turn told the run, with nothing fed by
 * hand. Its sibling rows: a wait that ended before the restart is carried on as
 * usual, and the person's next message asks again rather than reusing the old
 * card.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq, sessionMetadata } from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import type { StreamEvent } from '@dorkos/shared/types';
import { runtimeRegistry } from '../../core/runtime-registry.js';
import { dispatchMessage } from '../../session/message-dispatcher.js';
import { getOrCreateProjector, peekProjector } from '../../session/session-state-projector.js';
import {
  AGENT,
  boot,
  h,
  kill,
  pass,
  quick,
  settle,
  setUpHarness,
  tearDownHarness,
} from './restart-harness.js';

/** A tool approval as a runtime raises it on its stream. */
function approvalFor(toolCallId: string): StreamEvent {
  return {
    type: 'approval_required',
    data: {
      toolCallId,
      toolName: 'Bash',
      input: '{"command":"rm old.log"}',
      startedAt: Date.now(),
      timeoutMs: 600_000,
      hasSuggestions: false,
    },
  } as StreamEvent;
}

/** A turn that asks the person, then holds until `release` (the process dies first). */
function asking(toolCallId: string) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  async function* turn(content: string): AsyncGenerator<StreamEvent> {
    h.answered.push(content);
    yield { type: 'text_delta', data: { text: 'one moment' } };
    yield approvalFor(toolCallId);
    await held;
    yield { type: 'done', data: {} };
  }
  return { turn, release: () => release() };
}

/** Send a person's message to the chat through the dispatcher, as the web does. */
async function send(content: string, clientId: string, type = h.inner.type): Promise<void> {
  await dispatchMessage({
    origin: { kind: 'interactive' },
    sessionId: h.sessionId,
    clientId,
    content,
    projector: getOrCreateProjector(h.sessionId, AGENT.home),
    runtime: runtimeRegistry.get(type),
    cwd: AGENT.home,
  });
  await settle();
}

function onlyRun() {
  const runs = h.record!.store.listForChat(h.sessionId);
  expect(runs).toHaveLength(1);
  return runs[0]!;
}

function continuationsOf(runId: string) {
  return h.record!.store.listForChat(h.sessionId).filter((run) => run.continuesRunId === runId);
}

function lineOf(chatId: string) {
  return h.record!.view(chatId).find((run) => run.notice !== null)?.notice ?? null;
}

beforeEach(async () => {
  await setUpHarness();
});

afterEach(async () => {
  await tearDownHarness();
});

describe('K6: killed while waiting on the person, through the real dispatcher', () => {
  it('the turn tells its run it waits; after the restart nothing continues, and the "waited on you" line', async () => {
    const ask = asking('tc-old');
    h.inner.withScenarios([ask.turn]);
    boot();
    await send('clean up the logs', 'web-1');
    const run = onlyRun();
    expect(run.status).toBe('running');
    expect(run.waitingOnPerson).toBe(true);

    kill();
    boot();
    await pass();
    expect(h.record!.store.get(run.id)?.endingDetail.restart).toBe('waited_on_you');
    expect(continuationsOf(run.id)).toEqual([]);
    expect(lineOf(h.sessionId)).toBe('restart_waited_on_you');
    expect(h.answered).toEqual(['clean up the logs']);
  });

  it('K6g: a wait that ended before the restart is carried on as any cut turn is', async () => {
    const ask = asking('tc-done');
    h.inner.withScenarios([ask.turn, quick]);
    boot();
    await send('clean up the logs', 'web-1');
    const run = onlyRun();
    expect(run.waitingOnPerson).toBe(true);
    // The person answered before the restart, so the turn was working again when it died.
    peekProjector(h.sessionId)!.resolveInteraction('tc-done', 'approved');
    expect(h.record!.store.get(run.id)?.waitingOnPerson).toBe(false);

    kill();
    boot();
    expect(lineOf(h.sessionId)).toBe('restart_continued');
    await pass();
    expect(h.record!.store.get(run.id)?.endingDetail.restart).toBe('continued');
    expect(continuationsOf(run.id)).toHaveLength(1);
  });

  it("after the restart the old card is gone, and the person's next message asks again", async () => {
    const before = asking('tc-before');
    const after = asking('tc-after');
    h.inner.withScenarios([before.turn, after.turn]);
    boot();
    await send('clean up the logs', 'web-1');
    const run = onlyRun();

    kill();
    boot();
    await pass();
    expect(h.record!.store.get(run.id)?.endingDetail.restart).toBe('waited_on_you');
    // A yes to the old card finds nothing to answer in the new process.
    const projector = getOrCreateProjector(h.sessionId, AGENT.home);
    expect(projector.getPendingInteractions().map((card) => card.id)).not.toContain('tc-before');
    projector.resolveInteraction('tc-before', 'approved');

    await send('go ahead', 'web-2');
    // The new turn tries the action again and raises its own card.
    expect(projector.getPendingInteractions().map((card) => card.id)).toEqual(['tc-after']);
    const next = h.record!.store.listForChat(h.sessionId).find((r) => r.id !== run.id)!;
    expect(next.waitingOnPerson).toBe(true);
    after.release();
    await settle();
  });

  // Every runtime that carries a cut turn on: a turn of it that waited is not carried on.
  it.each(['claude-code', 'codex', 'opencode', 'doe'])(
    '%s: a turn waiting on the person is not carried on, though the runtime continues turns',
    async (type) => {
      const ask = asking(`tc-${type}`);
      const runtime = new FakeAgentRuntime(type).withScenarios([ask.turn]);
      runtime.getInternalSessionId.mockReturnValue(undefined);
      const base = runtime.getCapabilities();
      runtime.getCapabilities.mockImplementation(() => ({
        ...base,
        continuesInterruptedTurn: true,
        wakesForLostBackgroundWork: false,
      }));
      runtimeRegistry.register(runtime);
      h.db
        .update(sessionMetadata)
        .set({ runtime: type })
        .where(eq(sessionMetadata.sessionId, h.sessionId))
        .run();
      boot();
      await send('clean up the logs', 'web-1', type);
      const run = onlyRun();
      expect(run.runtime).toBe(type);
      expect(run.waitingOnPerson).toBe(true);

      kill();
      boot();
      await pass();
      expect(h.record!.store.get(run.id)?.endingDetail.restart).toBe('waited_on_you');
      expect(continuationsOf(run.id)).toEqual([]);
    }
  );
});

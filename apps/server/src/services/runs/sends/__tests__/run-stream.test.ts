/**
 * Who hears a run's words at the hub itself (spec `send-to-an-agent` §9.2), the
 * one place every door opens a run's stream through: an agent never gets
 * `run.text`, whether live, replayed or in a snapshot; every other kind does.
 * Every kind is told in `run.ended` whether the run's chat held outside words.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ulid } from 'ulidx';
import type { StreamEvent } from '@dorkos/shared/types';
import type { CallerIdentity } from '../../../core/capabilities/context/caller.js';
import { holdRun, releaseRun } from '../../../session/turn-port/facts.js';
import { runEventTeller } from '../../../session/turn-port/run-events.js';
import { createRunFactsSink } from '../../run-facts-sink.js';
import { RunStreamHub } from '../run-stream.js';
import { OTHER_AGENT, OWNER, sendWorld } from './send-fixture.js';

const runId = ulid();
afterEach(() => releaseRun(runId));

describe('RunStreamHub', () => {
  it.each<[CallerIdentity, boolean]>([
    [{ kind: 'agent', agentId: OTHER_AGENT }, false],
    [{ kind: 'person', accountId: OWNER }, true],
    [{ kind: 'program', accountId: OWNER, keyId: 'key-a' }, true],
    [{ kind: 'peer', credential: 'local-token' }, true],
  ])('gives $kind the words as they are written: %s', async (caller, hears) => {
    const world = sendWorld();
    holdRun(runId);
    const { report } = createRunFactsSink(world.record.store);
    report({
      kind: 'started',
      runId,
      sessionId: `hub-${caller.kind}`,
      runtime: 'claude-code',
      runtimeTurnRef: 1,
      openedBy: 'runtime',
    });
    const run = world.record.store.get(runId)!;
    const hub = new RunStreamHub({
      ...world.deps,
      replySoFar: () => 'Draft ',
      holdsOutsideWords: () => true,
    });
    /** Open a stream and hand back its frames, as they arrive. */
    const read = async (lastEventId?: string) => {
      const frames: string[] = [];
      const reader = {
        write: (f: string) => void frames.push(f),
        close: () => {},
        context: { caller },
      };
      await hub.open(run, reader, lastEventId);
      return frames;
    };
    const tell = runEventTeller(runId);

    const live = await read();
    tell({ type: 'approval_required', data: {} } as StreamEvent);
    tell({ type: 'text_delta', data: { text: 'ready.' } } as StreamEvent);
    const cursor = /^id: (.+)$/m.exec(live.find((f) => f.includes('run.held'))!)![1]!;
    const replayed = await read(cursor);
    const snapshot = await read();

    for (const frames of [live, replayed, snapshot]) {
      expect(frames.some((frame) => frame.includes('run.text'))).toBe(hears);
    }
    expect(live.some((frame) => frame.includes('run.held'))).toBe(true);
    expect(snapshot[0]).toContain('run.status');

    report({ kind: 'ended', runId, ending: 'completed' });
    await vi.waitFor(() => expect(live.at(-1)).toContain('run.ended'));
    expect(live.at(-1)).toContain('"outsideWords":true');
  });

  it('starts the reply over when a pause puts the run back in line', async () => {
    const world = sendWorld();
    holdRun(runId);
    const sink = createRunFactsSink(world.record.store);
    const base = { runId, sessionId: 'hub-paused', runtime: 'claude-code', runtimeTurnRef: 1 };
    sink.report({ kind: 'started', ...base, openedBy: 'runtime' });
    const hub = new RunStreamHub(world.deps);
    const read = async (lastEventId?: string) => {
      const frames: string[] = [];
      const reader = {
        write: (f: string) => void frames.push(f),
        close: () => {},
        context: { caller: { kind: 'person', accountId: OWNER } as const },
      };
      await hub.open(world.record.store.get(runId)!, reader, lastEventId);
      return frames;
    };
    const live = await read();
    runEventTeller(runId)({ type: 'text_delta', data: { text: 'Draft one.' } } as StreamEvent);
    const cursor = /^id: (.+)$/m.exec(live.at(-1)!)![1]!;
    sink.dispatcher.pauseCut(runId);
    await vi.waitFor(() => expect(live.at(-1)).toContain('"delta":"","snapshot":true'));
    for (const frames of [await read(), await read(cursor)]) {
      expect(frames.join('')).toContain('"status":"queued"');
      expect(frames.join('')).not.toContain('Draft one.');
    }
  });
});

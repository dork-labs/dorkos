/**
 * The anonymous `schedule_run_completed` usage event (DOR-5002), from the one
 * run-terminal seam: how a run ended and roughly how long it ran, never which
 * schedule. Real store and real listener, as `run-terminal-listener.test.ts`
 * drives them; the completion notice runs for real and raises nothing, since
 * no notification service is wired here.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { TelemetryEventInput } from '@dorkos/shared/telemetry-events';
import { TaskStore } from '../task-store.js';
import { createRunTerminalListener } from '../run-terminal-broadcaster.js';
import { setProductEventSink } from '../../../lib/telemetry-events/product-events.js';

/** Wait for the store's fire-and-forget terminal dispatch to settle. */
async function flush() {
  await Promise.resolve();
  await Promise.resolve();
}

describe('schedule_run_completed usage event', () => {
  let store: TaskStore;
  let events: TelemetryEventInput[];

  beforeEach(() => {
    store = new TaskStore(createTestDb());
    store.setOnRunTerminal(createRunTerminalListener(null));
    events = [];
    setProductEventSink((e) => events.push(e));
  });

  afterEach(() => {
    setProductEventSink(null);
    store.close();
  });

  it('reports a completed run with its duration bucketed, once', async () => {
    const task = store.createTask({
      name: 'nightly-digest',
      description: 'Write the digest',
      prompt: 'Write the digest.',
      agentId: 'agent-1',
      filePath: '/tmp/tasks/nightly-digest/SKILL.md',
    });
    const run = store.createRun(task.id, 'scheduled');
    await flush();
    expect(events).toEqual([]);

    store.updateRun(run.id, { status: 'completed', durationMs: 45_000 });
    await flush();

    expect(events).toEqual([
      {
        event: 'schedule_run_completed',
        properties: { outcome: 'completed', duration: '30s-2m' },
      },
    ]);
  });
});

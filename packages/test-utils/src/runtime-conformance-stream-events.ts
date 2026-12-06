/** Shared conformance for native turn events exposed to the transcript. */
import { expect, it } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import {
  BackgroundTaskDoneEventSchema,
  BackgroundTaskStartedEventSchema,
  DoneEventSchema,
  OperationProgressEventSchema,
  TextDeltaSchema,
} from '@dorkos/shared/schemas';

const TERMINAL_EVENT_TYPE = 'done';

/** One native helper lifecycle and the parent reply scripted by the adapter fixture. */
export interface SubagentTurnFixture {
  runtime: AgentRuntime;
  taskId: string;
  description: string;
  parentReply: string;
}

/**
 * Assert one `operation_progress` event satisfies the DOR-110 contract: it
 * parses against the shared schema and `percent` is present ONLY when the phase
 * is `determinate` (an indeterminate phase must carry no fraction).
 *
 * @param event - A StreamEvent whose `type` is `'operation_progress'`.
 */
export function assertOperationProgress(event: StreamEvent): void {
  const parsed = OperationProgressEventSchema.safeParse(event.data);
  expect(
    parsed.success,
    `malformed operation_progress: ${parsed.success ? '' : parsed.error.message}`
  ).toBe(true);
  if (parsed.success && !parsed.data.determinate) {
    expect(
      parsed.data.percent,
      'an indeterminate operation must not report a percent'
    ).toBeUndefined();
  }
}

/**
 * Assert the compaction progress and terminal events from one native turn.
 * @param events - The stream events drained from the compacting turn.
 */
export function assertCompactionProgress(events: StreamEvent[]): void {
  const progress = events.filter((event) => event.type === 'operation_progress');
  expect(
    progress.length,
    'a compacting turn must yield at least one operation_progress event'
  ).toBeGreaterThan(0);

  for (const event of progress) assertOperationProgress(event);

  const compaction = progress.filter(
    (event) => (event.data as { operation?: string }).operation === 'compaction'
  );
  expect(compaction.length, "a compacting turn must report operation 'compaction'").toBeGreaterThan(
    0
  );

  // Compaction must resolve — a `done` or `failed` phase always arrives so
  // the client's progress treatment can never get stuck open.
  const resolved = compaction.some((event) => {
    const state = (event.data as { state?: string }).state;
    return state === 'done' || state === 'failed';
  });
  expect(resolved, 'a compacting turn must resolve (done or failed)').toBe(true);

  // The stream still ends on the terminal event, compaction notwithstanding.
  expect(events[events.length - 1]!.type).toBe(TERMINAL_EVENT_TYPE);
}

/**
 * Register subagent lifecycle conformance for an adapter with a native fixture.
 * @param wiring - The native fixture factory and the shared turn runner.
 */
export function runtimeSubagentConformance(wiring: {
  subagentTurn: (() => SubagentTurnFixture) | undefined;
  runTurn: (runtime: AgentRuntime) => Promise<StreamEvent[]>;
}): void {
  const { subagentTurn, runTurn } = wiring;
  if (subagentTurn) {
    it('DOR-2519: reports a named helper and its completion in a successful parent turn', async () => {
      const fixture = subagentTurn();
      const events = await runTurn(fixture.runtime);

      const started = events.filter((event) => event.type === 'background_task_started');
      const completed = events.filter((event) => event.type === 'background_task_done');
      expect(started).toHaveLength(1);
      expect(completed).toHaveLength(1);

      const start = BackgroundTaskStartedEventSchema.parse(started[0]!.data);
      expect(start).toMatchObject({
        taskId: fixture.taskId,
        taskType: 'agent',
        description: fixture.description,
      });
      expect(BackgroundTaskDoneEventSchema.parse(completed[0]!.data)).toMatchObject({
        taskId: start.taskId,
        status: 'completed',
      });
      expect(events.indexOf(completed[0]!)).toBeGreaterThan(events.indexOf(started[0]!));

      const reply = events
        .filter((event) => event.type === 'text_delta')
        .map((event) => TextDeltaSchema.parse(event.data).text)
        .join('');
      expect(reply).toBe(fixture.parentReply);
      expect(events.filter((event) => event.type === 'error')).toEqual([]);
      expect(events.filter((event) => event.type === TERMINAL_EVENT_TYPE)).toHaveLength(1);
      expect(events.at(-1)?.type).toBe(TERMINAL_EVENT_TYPE);
      DoneEventSchema.parse(events.at(-1)?.data);
    });
  }
}

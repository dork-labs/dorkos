import type { BackgroundTaskPart, HistoryMessage } from '@dorkos/shared/types';
import { z } from 'zod';

const helper = z.object({
  agent_thread_id: z.uuid(),
  agent_path: z.string().startsWith('/'),
  kind: z.enum(['started', 'interrupted', 'completed']),
});

// Codex 0.163.0 writes legacy activity directly and structured activity as a
// completed turn item. The latter's kind is the helper state, not the wrapper.
const nativeActivity = z.discriminatedUnion('type', [
  helper.extend({
    type: z.literal('sub_agent_activity'),
    occurred_at_ms: z.unknown().optional(),
  }),
  z.object({
    type: z.literal('item_completed'),
    thread_id: z.string(),
    started_at_ms: z.unknown().optional(),
    completed_at_ms: z.unknown().optional(),
    item: helper.extend({ type: z.literal('SubAgentActivity') }),
  }),
]);

function positiveTime(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** Fold one parent rollout's stored helper states into cards where each helper first started. */
export function createNativeHelperHistory(parentThreadId: string) {
  const helpers = new Map<string, BackgroundTaskPart>();
  return (
    payload: { type?: unknown } | undefined,
    timestamp: unknown
  ): HistoryMessage | undefined => {
    if (payload?.type !== 'sub_agent_activity' && payload?.type !== 'item_completed') return;
    const activity = nativeActivity.safeParse(payload);
    if (!activity.success) return;
    const event = activity.data;
    if (event.type === 'item_completed' && event.thread_id !== parentThreadId) return;
    const item = event.type === 'item_completed' ? event.item : event;
    const taskId = item.agent_thread_id;
    if (taskId === parentThreadId) return;

    const found = helpers.get(taskId);
    if (item.kind !== 'started') {
      if (found) found.status = item.kind === 'interrupted' ? 'stopped' : 'complete';
      return;
    }
    if (found) return;

    const eventMs =
      event.type === 'item_completed'
        ? (positiveTime(event.started_at_ms) ?? positiveTime(event.completed_at_ms))
        : positiveTime(event.occurred_at_ms);
    const recordMs =
      typeof timestamp === 'string' ? positiveTime(Date.parse(timestamp)) : undefined;
    const part: BackgroundTaskPart = {
      type: 'background_task',
      taskType: 'agent',
      taskId,
      description: item.agent_path,
      status: 'untracked',
      startedAt: eventMs ?? recordMs ?? 0,
    };
    helpers.set(taskId, part);
    return {
      id: `native-helper-${taskId}`,
      role: 'assistant',
      content: '',
      parts: [part],
      ...(typeof timestamp === 'string' ? { timestamp } : {}),
    };
  };
}

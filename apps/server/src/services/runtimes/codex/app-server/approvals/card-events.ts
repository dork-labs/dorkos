import type { StreamEvent } from '@dorkos/shared/types';
import type { CodexInteractionKind, MappedServerRequest } from '../server-requests.js';

/** Open the mapped card and, for a standalone question, its matching tool. */
export function requestCardEvents(
  mapped: Extract<MappedServerRequest, { kind: CodexInteractionKind }>,
  previousKind: CodexInteractionKind | undefined,
  startedAt: number,
  countdownMs: number
): StreamEvent[] {
  const idField = mapped.kind === 'elicitation' ? 'interactionId' : 'toolCallId';
  // Codex asks directly, without an item/started notification. History only
  // attaches a prompt and its receipt to a tool that already has the same id.
  const events: StreamEvent[] = [];
  if (mapped.kind === 'question' && previousKind !== 'question') {
    events.push({
      type: 'tool_call_start',
      data: { toolCallId: mapped.interactionId, toolName: mapped.toolName, status: 'running' },
    });
  }
  return [
    ...events,
    {
      type: mapped.card.type,
      data: {
        [idField]: mapped.interactionId,
        ...mapped.card.data,
        timeoutMs: countdownMs,
        startedAt,
      },
    } as StreamEvent,
  ];
}

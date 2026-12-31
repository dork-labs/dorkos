/**
 * Which events in an in-progress turn answer a prompt the turn raised.
 *
 * @module features/chat/model/stream/turn-resolutions
 */
import type { SessionEvent } from '@dorkos/shared/session-stream';
import type { PendingInteractionDTO } from '@dorkos/shared/types';

/**
 * Whether an event answers a prompt raised earlier in the turn. Each fold is a
 * no-op when its prompt is not in the parts it is given, so replaying these onto
 * a closed segment touches only the prompts that segment raised.
 *
 * @param event - Any event from the in-progress turn.
 */
function isPromptResolution(event: SessionEvent): boolean {
  return (
    event.type === 'interaction_resolved' ||
    event.type === 'capability_approval_resolved' ||
    event.type === 'mcp_signin_resolved'
  );
}

interface TurnSegment {
  events: SessionEvent[];
  pending: PendingInteractionDTO[];
  entry?: Extract<SessionEvent, { type: 'turn_input' | 'context_staged' }>;
}

/**
 * Keep a question in the bubble that opened it, even when a person stages
 * a note while it waits. A second result in the tail would mint a bare tool.
 * Other pending cards still belong to the open tail.
 */
export function splitTurn(events: SessionEvent[], pending: PendingInteractionDTO[]): TurnSegment[] {
  let tail: TurnSegment = { events: [], pending: [] };
  const segments = [tail];
  const questions = new Map<string, TurnSegment>();
  for (const event of events) {
    if (event.type === 'turn_input' || event.type === 'context_staged') {
      tail.entry = event;
      tail = { events: [], pending: [] };
      segments.push(tail);
    } else if (isPromptResolution(event)) {
      // An answer may land after its prompt's bubble has closed.
      for (const segment of segments) segment.events.push(event);
    } else if (
      event.type === 'question_prompt' ||
      ((event.type === 'tool_call' || event.type === 'tool_result') &&
        event.toolName === 'AskUserQuestion')
    ) {
      const id = event.type === 'question_prompt' ? event.id : event.toolCallId;
      const owner = questions.get(id) ?? tail;
      questions.set(id, owner);
      owner.events.push(event);
    } else {
      tail.events.push(event);
    }
  }
  for (const dto of pending) {
    const owner = dto.type === 'question' ? questions.get(dto.id) : undefined;
    (owner ?? tail).pending.push(dto);
  }
  return segments;
}

/**
 * The interaction ids an `interaction_resolved` in this turn already answered.
 *
 * @param events - The in-progress turn's events.
 */
export function settledInteractionIds(events: SessionEvent[]): Set<string> {
  const ids = new Set<string>();
  for (const event of events) {
    if (event.type === 'interaction_resolved') ids.add(event.id);
  }
  return ids;
}

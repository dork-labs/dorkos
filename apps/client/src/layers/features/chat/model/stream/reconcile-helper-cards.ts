import type { BackgroundTaskPart, MessagePart } from '@dorkos/shared/types';
import type { SessionEvent } from '@dorkos/shared/session-stream';
import type { ChatMessage } from '../chat-types';

/** Keep a helper's live updates on the card in the reply that started it. */
export function reconcileHelperCards(
  messages: ChatMessage[],
  inProgressTurn: readonly SessionEvent[]
): ChatMessage[] {
  const updates = inProgressTurn.filter((event) => event.type === 'subagent_update');
  if (updates.length === 0) return messages;

  // Check starts across the whole live turn. A newer lifetime could have begun
  // before a steer, leaving only an update in the current assistant bubble.
  const starts = new Map<string, number | undefined>();
  for (const update of updates) {
    if (
      update.status === 'running' &&
      (update.taskType !== undefined || update.startedAt !== undefined)
    ) {
      starts.set(update.taskId, update.startedAt);
    }
  }
  const history = new Map<string, BackgroundTaskPart>();
  const replacements = new Map<BackgroundTaskPart, BackgroundTaskPart>();
  const duplicates = new Set<BackgroundTaskPart>();
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type !== 'background_task' || part.taskType !== 'agent') continue;
      if (!message._streaming) {
        history.set(part.taskId, part);
        continue;
      }
      const anchor = history.get(part.taskId);
      if (!anchor || (starts.has(part.taskId) && starts.get(part.taskId) !== anchor.startedAt)) {
        continue;
      }

      duplicates.add(part);
      const current = replacements.get(anchor) ?? anchor;
      if (current.status !== 'running') continue;
      // An update may contain only the ending. Preserve the start's identity
      // and every detail the runtime did not report again on the live event.
      replacements.set(anchor, {
        ...current,
        status: part.status,
        description: part.description ?? current.description,
        toolUses: part.toolUses ?? current.toolUses,
        lastToolName: part.lastToolName ?? current.lastToolName,
        summary: part.summary ?? current.summary,
        ambient: part.ambient ?? current.ambient,
      });
    }
  }

  if (duplicates.size === 0) return messages;
  return messages.flatMap((message) => {
    const parts = message.parts.flatMap<MessagePart>((part) => {
      if (part.type !== 'background_task') return [part];
      if (duplicates.has(part)) return [];
      return [replacements.get(part) ?? part];
    });
    if (parts.length === 0 && message.parts.length !== 0) return [];
    return [
      parts.length === message.parts.length &&
      parts.every((part, index) => part === message.parts[index])
        ? message
        : { ...message, parts },
    ];
  });
}

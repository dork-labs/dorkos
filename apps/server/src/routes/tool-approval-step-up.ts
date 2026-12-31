/** An "Always allow" for a runtime's tool, bound to the full pending request. */
import type { SessionAnswerRequest } from '@dorkos/shared/schemas';
import { requestNoteLabel, requestNotes } from '@dorkos/shared/approval-request';
import { toolApprovalHash } from '@dorkos/shared/approval-text';
import type { StepUpStatement } from '../services/core/capabilities/declarations/step-up-hold.js';
import { peekProjector } from '../services/session/session-state-projector.js';

/** The pending tool call with this id, and the stream it waits in. */
function pendingToolCall(sessionId: string, id: string) {
  const projector = peekProjector(sessionId);
  const request = projector
    ?.getPendingInteractions()
    .find((entry) => entry.id === id && entry.type === 'approval');
  return projector && request?.type === 'approval'
    ? { generation: projector.streamGeneration, request }
    : undefined;
}

/**
 * Read a stable hash for a pending tool call, or none once it is gone.
 *
 * @param sessionId - The chat.
 * @param id - The tool call.
 */
export function pendingToolApprovalHash(sessionId: string, id: string): string | undefined {
  const pending = pendingToolCall(sessionId, id);
  return pending && toolApprovalHash(pending.generation, pending.request);
}

/**
 * What the "Confirm it's you" sheet shows for an Always allow, and the pending request it is bound
 * to: one that changed while the sheet was up runs nothing.
 *
 * @param sessionId - The chat.
 * @param answer - The yes.
 * @returns The statement, or `undefined` when nothing waits under that id.
 */
export function toolApprovalStatement(
  sessionId: string,
  { toolCallId, alwaysAllowBreadth }: Extract<SessionAnswerRequest, { kind: 'approve' }>
): StepUpStatement | undefined {
  const pending = pendingToolCall(sessionId, toolCallId);
  if (!pending) return undefined;
  const { request } = pending;
  const hash = toolApprovalHash(pending.generation, request);
  return {
    target: sessionId,
    input: {
      sessionId,
      ids: [toolCallId],
      always: true,
      breadth: alwaysAllowBreadth ?? 'tool',
    },
    reason: [
      request.title ?? request.displayName ?? request.toolName,
      ...requestNotes({
        toolName: request.toolName,
        input: request.input,
        description: request.description,
      }).map((note) => `${requestNoteLabel(note)} ${note.text}`),
      request.input,
    ]
      .filter(Boolean)
      .join('\n'),
    notes: [
      alwaysAllowBreadth === 'server'
        ? 'Always allow every tool from this server, including future tools.'
        : 'Always allow this tool.',
    ],
    boundTo: {
      worked: hash,
      current: () => pendingToolApprovalHash(sessionId, toolCallId) ?? null,
      shownHash: hash,
    },
    heldState: hash,
  };
}

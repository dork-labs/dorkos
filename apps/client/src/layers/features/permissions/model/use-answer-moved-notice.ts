/**
 * Answer the Inbox notice for marked agents that moved: mark some again, leave
 * the rest, and say so with an Undo. The Inbox row and the dialog's "moved"
 * mode both answer through this, so they say the same thing.
 *
 * @module features/permissions/model/use-answer-moved-notice
 */
import { useCallback } from 'react';
import { toast } from 'sonner';
import type { OwnerMadeAgent } from '@dorkos/shared/permissions';
import { useAnswerOwnerMadeMoved, useUndoPermission } from '@/layers/entities/permissions';
import { OWNER_MADE_UNDO, ownerMadeMarkedAgain } from '../lib/owner-made-copy';
import { reportPermissionFailure } from '../lib/report-failure';

/** What {@link useAnswerMovedNotice} hands back. */
export interface AnswerMovedNotice {
  /**
   * Send the answer. Marking waits on the owner's confirmation; a refusal is
   * reported and changes nothing. Once it lands, a mark says so in a toast with
   * Undo; leaving agents as they are says nothing.
   *
   * @param marked - The moved agents to mark again.
   * @param left - The moved agents to leave as they are.
   * @param onDone - Called once the answer lands, before the toast.
   */
  send: (
    marked: readonly OwnerMadeAgent[],
    left: readonly OwnerMadeAgent[],
    onDone?: () => void
  ) => void;
  /** Whether an answer is in flight. */
  isPending: boolean;
}

/**
 * Answer the moved notice, with its toast and Undo.
 *
 * The Undo runs through `mutateAsync` and catches its own failure: by the time
 * anyone presses it the row is gone, and a gone row's per-call `onError` never
 * runs.
 */
export function useAnswerMovedNotice(): AnswerMovedNotice {
  const answer = useAnswerOwnerMadeMoved();
  const { mutateAsync: undo } = useUndoPermission();
  const { mutate } = answer;
  const send = useCallback<AnswerMovedNotice['send']>(
    (marked, left, onDone) =>
      mutate(
        { marked: marked.map((agent) => agent.id), left: left.map((agent) => agent.id) },
        {
          onSuccess: ({ eventId }) => {
            onDone?.();
            if (marked.length === 0) return;
            toast.success(
              ownerMadeMarkedAgain(marked.map((agent) => agent.name)),
              eventId
                ? {
                    action: {
                      label: OWNER_MADE_UNDO,
                      onClick: () => void undo({ eventId }).catch(reportPermissionFailure),
                    },
                  }
                : {}
            );
          },
          onError: reportPermissionFailure,
        }
      ),
    [mutate, undo]
  );
  return { send, isPending: answer.isPending };
}

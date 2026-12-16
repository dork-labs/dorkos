/**
 * The two things a person can do with a message another agent left in this
 * chat's queue (DOR-3060): send it now, or not deliver it. Neither edits it;
 * those words are the other agent's.
 *
 * @module features/chat/model/messaging/use-agent-queue-actions
 */
import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import type { SteerQueuedChatMessageResponse } from '@dorkos/shared/schemas';
import { useTransport } from '@/layers/shared/model';

/**
 * What a row says after Send now could only move it to the front.
 *
 * @internal Exported for testing.
 */
export function sendNowNotice(result: SteerQueuedChatMessageResponse): string | null {
  if (result.outcome === 'steered') return null;
  return result.reason === 'no-running-turn'
    ? 'Sends next.'
    : 'Sends next. This agent can’t take it mid-turn.';
}

/**
 * What the person is told once a message is taken off the queue.
 *
 * @param senderName - The sending agent, or `null` when nobody knows who sent it.
 * @internal Exported for testing.
 */
export function notDeliveredLine(senderName: string | null): string {
  return senderName === null
    ? 'Not delivered. The chat that sent it shows it.'
    : `Not delivered. ${senderName}’s chat shows it.`;
}

/** Send now and Don't deliver, for a queued message from another agent. */
export interface AgentQueueActions {
  /** Send it into the running turn, or put it first when it may not join. */
  sendNow: (id: string, onFailed?: () => void) => void;
  /** Take it off the queue; its sender (`null` when unknown) is told who removed it. */
  dontDeliver: (id: string, senderName: string | null, onFailed?: () => void) => void;
  /** Rows whose Send now is on its way, so a second press waits for the first. */
  sending: ReadonlySet<string>;
  /** A row's note after Send now moved it to the front instead, by row id. */
  notices: Readonly<Record<string, string>>;
}

/** A queue call that failed only because the message already left the queue. */
function isGone(err: unknown): boolean {
  return (err as { code?: string })?.code === 'queued_message_not_found';
}

/** A queue call refused because the message is already on its way into a turn. */
function isOnItsWay(err: unknown): boolean {
  return (err as { code?: string })?.code === 'queued_message_launching';
}

/**
 * Send now and Don't deliver for one chat's queue.
 *
 * @param sessionId - The chat whose queue holds the messages.
 */
export function useAgentQueueActions(sessionId: string | null): AgentQueueActions {
  const transport = useTransport();
  const [notices, setNotices] = useState<Record<string, string>>({});
  const [sending, setSending] = useState<ReadonlySet<string>>(new Set());

  const sendNow = useCallback(
    (id: string, onFailed?: () => void) => {
      if (!sessionId) return;
      setSending((prev) => new Set(prev).add(id));
      const done = () =>
        setSending((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      void transport.steerQueuedChatMessage(sessionId, id).then(
        (result) => {
          done();
          const notice = sendNowNotice(result);
          if (notice !== null) setNotices((prev) => ({ ...prev, [id]: notice }));
        },
        (err: unknown) => {
          done();
          // Gone, or already on its way (a press from another window): both
          // mean the message is going, which is what was asked.
          if (isGone(err) || isOnItsWay(err)) return;
          // It stays where it was: whoever was waiting for it to leave stops.
          onFailed?.();
          toast.error('Couldn’t send that message now');
        }
      );
    },
    [sessionId, transport]
  );

  const dontDeliver = useCallback(
    (id: string, senderName: string | null, onFailed?: () => void) => {
      if (!sessionId) return;
      void transport.removeQueuedMessage(sessionId, id).then(
        () => toast(notDeliveredLine(senderName)),
        (err: unknown) => {
          if (isGone(err)) return;
          // Send now was already carrying it into the running turn.
          if (isOnItsWay(err)) {
            toast('It’s already on its way.');
            return;
          }
          onFailed?.();
          toast.error('Couldn’t take that message off the queue');
        }
      );
    },
    [sessionId, transport]
  );

  return { sendNow, dontDeliver, notices, sending };
}

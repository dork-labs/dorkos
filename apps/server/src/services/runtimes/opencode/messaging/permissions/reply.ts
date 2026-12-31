/** Bounded permission delivery to the sidecar that raised the request. */
import type { OpencodeClient } from '@opencode-ai/sdk';
import type { StreamEvent } from '@dorkos/shared/types';
import { logger } from '../../../../../lib/logger.js';
import type { OpenCodeClientProvider } from '../../sessions/session-mapper.js';
import type { ApprovalRouting } from '../approvals.js';
import { awaitSidecarAck } from '../bounded-abort.js';

/**
 * The only OpenCode permission responses DorkOS ever sends. `always` is
 * deliberately excluded: it would persist a rule in OpenCode's own store and
 * diverge from DorkOS's approval model (NOTES.md §2).
 */
type PermissionResponse = 'once' | 'reject';

/**
 * Answer one permission request on the sidecar (`once` approve / `reject`
 * deny). `POST /session/{id}/permissions/{permissionID}` is the route the
 * SDK client exposes, and 1.18.15 still serves it: a live approve and a live
 * deny were both accepted (200) and both echoed back as `permission.replied`
 * (2026-08-11, DOR-1147). It names the session, so OpenCode routes it to the
 * session's own folder. The sidecar has since grown a second spelling
 * (`POST /permission/{requestID}/reply`) that the SDK does not expose yet and
 * that names no session. Only a refusal that must tell the model why uses it
 * (`rejectPermissionWithReason`); everything else answers here.
 *
 * @param provider - Sidecar client source, routed by `target.cwd`
 * @param target - The OpenCode session that RAISED the request, and its cwd
 * @param permissionID - `Permission.id` to answer
 * @param response - `once` to approve, `reject` to deny
 */
export async function respondPermission(
  provider: OpenCodeClientProvider,
  target: { ocSessionId: string; cwd: string; client?: OpencodeClient; signal?: AbortSignal },
  permissionID: string,
  response: PermissionResponse
): Promise<void> {
  const client = target.client ?? (await provider.getClient(target.cwd));
  const result = await client.postSessionIdPermissionsPermissionId({
    path: { id: target.ocSessionId, permissionID },
    body: { response },
    ...(target.signal ? { signal: target.signal } : {}),
  });
  if (result.error !== undefined || result.data !== true)
    throw new Error('OpenCode did not confirm the permission reply.');
}

type ReplyOwner = ApprovalRouting['automaticReply'];

/** Do not requeue a repeated request, even if the sidecar never acknowledged our reply. */
export function alreadyAnswered(
  owner: ReplyOwner,
  sessionID: string,
  permissionID: string
): boolean {
  return owner?.answered?.has(JSON.stringify([sessionID, permissionID])) ?? false;
}

/** Claim one decision on the original client before the first network call. */
export function reserveReply(owner: ReplyOwner, sessionID: string, permissionID: string): boolean {
  if (!owner) return true;
  if (!owner.ownsSession() || alreadyAnswered(owner, sessionID, permissionID)) return false;
  (owner.answered ??= new Set()).add(JSON.stringify([sessionID, permissionID]));
  return true;
}

/**
 * One answer per automatic decision (DOR-3414). Losing the reply does not mean
 * the operation never ran. Never send it again or offer a person another choice.
 * Only native idle or stream loss ends the turn, even after a confirmed stop.
 */
export async function* answerAutomatically(
  provider: OpenCodeClientProvider,
  turn: ApprovalRouting,
  ocSessionId: string,
  permissionID: string,
  response: PermissionResponse
): AsyncGenerator<StreamEvent> {
  const target = { ocSessionId, cwd: turn.cwd };
  const owner = turn.automaticReply;
  if (!owner) {
    await respondPermission(provider, target, permissionID, response);
    return;
  }
  if (!reserveReply(owner, ocSessionId, permissionID)) return;
  const ack = await awaitSidecarAck(async (deadline) => {
    const stopped = turn.signal?.aborted;
    const signal = turn.signal && !stopped ? AbortSignal.any([turn.signal, deadline]) : deadline;
    const address = { ...target, client: owner.client, signal };
    await respondPermission(provider, address, permissionID, stopped ? 'reject' : response);
    return true;
  });
  if (ack.kind === 'settled' && ack.confirmed) return;
  logger.warn('[OpenCodeRuntime] automatic permission reply unconfirmed', {
    sessionId: turn.sessionId,
  });
  let message = 'OpenCode didn’t confirm the permission reply. Check the result before retrying.';
  if (!turn.signal?.aborted && owner.ownsSession()) {
    const stop = await owner.stop();
    message =
      stop.outcome === 'acked'
        ? 'OpenCode accepted Stop. Permission reply unconfirmed. Check the result before retrying.'
        : 'OpenCode didn’t confirm the permission reply or stop. Check whether it’s still running.';
  }
  yield {
    type: 'error',
    data: { code: 'permission_reply_unconfirmed', category: 'execution_error', message },
  };
}

/** Refuse an uncertain command on the original client and tell the load gate to release it. */
export async function* refuseUnconfirmedShell(
  provider: OpenCodeClientProvider,
  turn: ApprovalRouting,
  sessionID: string,
  toolCallId: string,
  reason: string
): AsyncGenerator<StreamEvent> {
  const reasonType = turn.signal?.aborted ? 'turn_stopped' : 'shell_unconfirmed';
  yield* answerAutomatically(provider, turn, sessionID, toolCallId, 'reject');
  yield {
    type: 'permission_denied',
    data: {
      toolCallId,
      toolName: 'bash',
      reasonType,
      reason,
      message: reason,
    },
  };
}

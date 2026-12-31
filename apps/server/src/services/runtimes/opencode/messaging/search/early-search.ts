import type { ApprovalEvent } from '@dorkos/shared/types';
import { searchRootFor } from '../../events/permission-input.js';
import type { ApprovalRouting } from '../approvals.js';
import { awaitSidecarAck } from '../bounded-abort.js';

/**
 * OpenCode can ask before the running part reaches the event stream. Read the
 * exact part on the original sidecar while the ask is live. Never authorize a
 * search from a pattern or a path in permission metadata alone.
 */
export async function confirmEarlySearch(
  turn: ApprovalRouting,
  approval: ApprovalEvent,
  sessionID: string
): Promise<Pick<ApprovalEvent, 'toolName' | 'input'>> {
  const { toolName, toolCallId } = approval;
  const { automaticReply: owner, permissions, signal } = turn;
  const requested = permissions.earlySearch?.get(toolCallId);
  const current = () =>
    !signal?.aborted &&
    owner?.ownsSession() &&
    permissions.pendingPermissionSessions.get(toolCallId) === sessionID &&
    permissions.earlySearch?.get(toolCallId) === requested;
  const unknown = { toolName, input: '{}' };
  if (!owner || !requested || !current()) return unknown;
  const { messageID, callID } = requested;
  let root: string | undefined;
  const lookup = await awaitSidecarAck(async (deadline) => {
    const result = await owner.client.session.message({
      path: { id: sessionID, messageID },
      query: { directory: turn.directory },
      signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
    });
    const info = result.data?.info;
    if (
      result.error ||
      !result.data ||
      !info ||
      info.role !== 'assistant' ||
      info.sessionID !== sessionID ||
      info.id !== messageID
    )
      return false;
    const parts = result.data.parts.filter((p) => p.type === 'tool' && p.callID === callID);
    const part = parts[0];
    if (
      parts.length !== 1 ||
      part?.type !== 'tool' ||
      part.sessionID !== sessionID ||
      part.messageID !== messageID
    )
      return false;
    const { status, input } = part.state;
    root = searchRootFor(toolName, { messageID, tool: part.tool, status, input });
    if (!root) return false;
    const metadata = JSON.parse(approval.input);
    return (
      (metadata.path === undefined || metadata.path === root) &&
      (metadata.pattern === undefined || metadata.pattern === input.pattern)
    );
  });
  if (lookup.kind !== 'settled' || !lookup.confirmed || !current()) return unknown;
  return { toolName, input: JSON.stringify({ dorkosSearchRoot: root }) };
}

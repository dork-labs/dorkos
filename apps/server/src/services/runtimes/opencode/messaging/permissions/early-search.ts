import type { ApprovalEvent } from '@dorkos/shared/types';
import {
  searchRootFor,
  shellInputFor,
  type NativeToolInput,
} from '../../events/permission-input.js';
import type { ApprovalRouting } from '../approvals.js';
import { awaitSidecarAck } from '../bounded-abort.js';

/**
 * OpenCode can ask before the running part reaches the event stream. Read the
 * exact part on the original sidecar while the ask is live. Never authorize a
 * search from a pattern or a path in permission metadata alone.
 */
async function readEarlyTool(
  turn: ApprovalRouting,
  approval: ApprovalEvent,
  sessionID: string
): Promise<NativeToolInput | undefined> {
  const { toolCallId } = approval;
  const { automaticReply: owner, permissions, signal } = turn;
  const requested = permissions.earlyTool?.get(toolCallId);
  const current = () =>
    !signal?.aborted &&
    owner?.ownsSession() &&
    permissions.pendingPermissionSessions.get(toolCallId) === sessionID &&
    permissions.earlyTool?.get(toolCallId) === requested;
  if (!owner || !requested || !current()) return;
  const { messageID, callID } = requested;
  let snapshot: NativeToolInput | undefined;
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
    snapshot = { messageID, tool: part.tool, status, input };
    return true;
  });
  if (lookup.kind !== 'settled' || !lookup.confirmed || !current()) return;
  return snapshot;
}

/** A search without a confirmed root will be refused by the protected-files check. */
export async function confirmEarlySearch(
  turn: ApprovalRouting,
  approval: ApprovalEvent,
  sessionID: string
): Promise<Pick<ApprovalEvent, 'toolName' | 'input'>> {
  const call = await readEarlyTool(turn, approval, sessionID);
  const { toolName } = approval;
  const root = searchRootFor(toolName, call, JSON.parse(approval.input));
  return { toolName, input: JSON.stringify({ dorkosSearchRoot: root }) };
}

/** Capture the identity of a parent shell request across lookup, load and guard waits. */
export function earlyShellOwner(turn: ApprovalRouting, ask: ApprovalEvent) {
  const { permissions, automaticReply: owner, ocSessionId } = turn;
  const id = ask.toolCallId;
  const early = ask.toolName === 'bash' && permissions.earlyTool?.get(id);
  if (!early || permissions.pendingPermissionSessions.get(id) !== ocSessionId) return;
  return () =>
    permissions.earlyTool?.get(id) === early &&
    permissions.pendingPermissionSessions.get(id) === ocSessionId &&
    !!owner?.ownsSession() &&
    turn.automaticReply === owner;
}

/** Verify the session's own shell before load gating. Never assume the parent folder for a child. */
export async function confirmEarlyShell(
  turn: ApprovalRouting,
  approval: ApprovalEvent
): Promise<ApprovalEvent | undefined> {
  const sessionID = turn.permissions.pendingPermissionSessions.get(approval.toolCallId);
  if (approval.toolName !== 'bash' || !sessionID || sessionID !== turn.ocSessionId) return;
  const metadata = JSON.parse(approval.input);
  if (typeof metadata.command !== 'string') return;
  const call = await readEarlyTool(turn, approval, sessionID);
  const shell = shellInputFor(call, metadata);
  if (!shell) return;
  return { ...approval, input: JSON.stringify({ ...metadata, ...shell }), inputComplete: true };
}

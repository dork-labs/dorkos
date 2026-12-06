/**
 * Claiming a start slot for a chat `session_start` starts from another chat, and
 * writing who started it: the first line, the limits and the scheduled origin
 * (DOR-3703, ME) all hang off that one row.
 *
 * @module services/conversations/chat-messages/spin-off/session-start-reserve
 */
import type { StartServices } from './start-services.js';
import type { StartReservation } from '../../../extensions/start-work.js';
import type { SessionStartPermission } from './session-start-permission.js';
import type { AgentToolDeps } from '../../../core/agent-tool-kit/agent-tool-kit.js';

/**
 * Claim a start slot for a chat started from `parentSessionId`, recording who
 * started it. The new chat inherits the parent's origin extension, so it counts
 * against that extension's start limits and is refused past them. A chat the work
 * queue starts has no parent and is written as scheduled, whoever queued it
 * (DOR-3703, MUST-G). Without a calling chat (the external `/mcp` server) or before
 * boot wired the seam, nothing is recorded and nothing is limited here.
 */
export function reserveChatStart(
  services: StartServices,
  start: {
    sessionId: string;
    parentSessionId: string | null;
    reason: string | undefined;
    permission: SessionStartPermission;
    reportBack: boolean;
    taskStore: AgentToolDeps['taskStore'];
    unattended?: boolean;
  }
): { ok: true; reservation: StartReservation | null } | { ok: false; message: string } {
  const { sessionId, parentSessionId, reason, permission, reportBack, taskStore } = start;
  const service = services.getStartWorkService();
  if (service && start.unattended) {
    return { ok: true, reservation: service.reserveUnattended(sessionId, 'chat-start') };
  }
  if (!parentSessionId || !service) return { ok: true, reservation: null };
  const claimed = service.reserveFromChat({
    sessionId,
    mint: 'chat-start',
    parentSessionId,
    reason: reason ?? null,
    permissionMode: permission.mode,
    starterPermissionMode: permission.callerMode,
    permissionSameAsStarter: permission.sameAsCaller,
    reportBack,
    // On the new chat's own row, because retention prunes the run behind it (DOR-3703, ME).
    scheduledOrigin: services.scheduledOriginStamp(parentSessionId, taskStore),
  });
  return claimed.ok
    ? { ok: true, reservation: claimed.reservation }
    : { ok: false, message: claimed.error.message };
}

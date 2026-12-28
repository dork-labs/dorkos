/**
 * The audit row each mini app forward and room reply leaves, refused ones included (DOR-3325,
 * DOR-3017). The bar records what it refuses (`mini-app-caller-doors.ts`), and the calls record the
 * rest through what `extension-call-doors.ts` hands them.
 *
 * @module routes/mini-app-call-audit
 */
import type { AuditedApp } from '../services/extensions/http-capabilities/extension-call-deps.js';
import { recordAudit } from '../services/record/audit/audit-trail.js';

/**
 * Record one forward, or a refused one. The actor is the person (the
 * request's own audit scope); the target is the mini app it came through, so
 * a search for what one mini app did finds every forward. The words and the
 * item's title are not copied here: they are in the Direct chat, by the
 * forward's id.
 *
 * @param app - The mini app.
 * @param outcome - How it ended.
 * @param why - Which rule refused it.
 * @param sent - What was posted, by id.
 */
export function auditForward(
  app: AuditedApp,
  outcome: 'ok' | 'refused' | 'failed',
  why?: string,
  sent?: { readonly forwardId: string; readonly agentId: string; readonly itemId: string }
): void {
  recordAudit({
    action: 'extension.person_forward',
    operation: 'create',
    outcome,
    target: { type: 'extension', id: app.id, name: app.name },
    ...(sent
      ? {
          change: [
            { field: 'forwardEntryId', after: sent.forwardId },
            { field: 'agentId', after: sent.agentId },
            { field: 'itemId', after: sent.itemId },
          ],
        }
      : {}),
    summary:
      outcome === 'ok'
        ? `Forwarded a comment to an agent through ${app.name}`
        : `A comment through ${app.name} was not forwarded`,
    ...(why ? { error: why } : {}),
  });
}

/**
 * Record one reply, or a refused one. The actor is the person (the request's
 * own audit scope); the target is the mini app it came through, so a search
 * for what one mini app did finds every reply it posted, in the room named as
 * the target's container. The reply's entry id rides as the change.
 *
 * @param app - The mini app it came through.
 * @param roomId - The room.
 * @param entryId - The reply once posted, else the thread's root entry.
 * @param outcome - How it ended.
 * @param why - Which rule refused it.
 */
export function auditReply(
  app: AuditedApp,
  roomId: string,
  entryId: string,
  outcome: 'ok' | 'refused' | 'failed',
  why?: string
): void {
  recordAudit({
    action: 'extension.room_reply',
    operation: 'create',
    outcome,
    target: { type: 'extension', id: app.id, name: app.name, containerId: roomId },
    change: [{ field: outcome === 'ok' ? 'replyEntryId' : 'threadRootEntryId', after: entryId }],
    summary:
      outcome === 'ok'
        ? `Replied in a room thread through ${app.name}`
        : `A reply through ${app.name} was not posted`,
    ...(why ? { error: why } : {}),
  });
}

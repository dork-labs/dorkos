/**
 * The owner's half of linking computers to a hub (step B3, DOR-2946), mounted
 * inside `/api/hub/computers` (`routes/hub-computers.ts`), behind the same
 * guard: a hub only, the owner's own browser sign-in only, never an agent or
 * an API key.
 *
 * - `POST /link-code` mints a one-time link code (`hub-relay/link-codes.ts`)
 *   and answers it with the hub's host folded in, for the owner to copy to the
 *   computer. Never cached.
 * - `DELETE /:computerId` unlinks a computer: its relay secret stops working
 *   at once, and any connection it has open is closed. An agent computer's
 *   record is kept, marked unlinked (`services/space-computers/`).
 *
 * The computer's half, redeeming the code, is `routes/hub-link.ts`.
 *
 * @module routes/hub-computer-links
 */
import type { Hono } from 'hono';
import { formatRelayLinkCode } from '@dorkos/shared/session-relay-link';
import type { AuditActor, AuditOutcome } from '@dorkos/shared/audit-schemas';
import type { ApiEnv } from '../http/api-chain.js';
import { problem } from '@dorkos/http-kit';
import { currentAuditActor } from '../services/record/audit/audit-context.js';
import { recordAudit } from '../services/record/audit/audit-trail.js';
import {
  forgetLinkedComputer,
  hubLinkCodes,
  liveServingOrigin,
  readLinkedComputers,
  type LinkedComputer,
  type MintedLinkCode,
} from '../services/core/hub-relay/index.js';
import { apiNotFound } from '../http/unclaimed.js';
import {
  inRecordQueue,
  recordUnlinked,
  spaceComputerStore,
} from '../services/space-computers/index.js';

/** What the owner's link routes read and write, injectable for tests. */
export interface HubComputerLinkDeps {
  /** The hub's origin while it serves; `null` otherwise. */
  servingOrigin: () => string | null;
  /** Mint a code, remembering who asked for it. */
  mint: (mintedBy: AuditActor | undefined) => MintedLinkCode;
  /** Unlink a computer; whether it was linked. */
  forget: (computerId: string) => Promise<boolean>;
  /** A linked computer's stored record, or `null`. */
  record: (computerId: string) => LinkedComputer | null;
}

/** The live store, codes and serving state. */
export const liveHubComputerLinkDeps: HubComputerLinkDeps = {
  servingOrigin: liveServingOrigin,
  // A Mac linking for the chat operations. No route reads a role from a request.
  mint: (mintedBy) => hubLinkCodes.mint({ kind: 'chats' }, mintedBy),
  // In the records' queue, so a link or the repair never sees half an unlink.
  forget: (computerId) =>
    inRecordQueue(async () => {
      const hostId = readLinkedComputers().find((row) => row.computerId === computerId)?.hostId;
      const removed = await forgetLinkedComputer(computerId);
      const store = spaceComputerStore();
      if (removed && store) recordUnlinked(store, computerId, hostId);
      return removed;
    }),
  record: (computerId) =>
    readLinkedComputers().find((computer) => computer.computerId === computerId) ?? null,
};

/** Record an owner's link change, readable by them alone. */
function auditLinkChange(entry: {
  action: string;
  operation: 'create' | 'remove';
  summary: string;
  outcome: AuditOutcome;
  target: { type: string; id: string; name?: string };
}): void {
  const scope = currentAuditActor();
  recordAudit({
    ...entry,
    ...(scope ? { visibility: 'participants', participants: [scope.actor.accountId] } : {}),
  });
}

/**
 * Mount the owner's link routes on the `/api/hub/computers` group, after its
 * guard.
 *
 * @param router - The group, its guard already in place.
 * @param deps - Override for tests; defaults to the live hub.
 */
export function mountHubComputerLinkRoutes(
  router: Hono<ApiEnv>,
  deps: HubComputerLinkDeps = liveHubComputerLinkDeps
): void {
  router.post('/link-code', (c) => {
    const origin = deps.servingOrigin();
    if (!origin) {
      return problem(c, 'temporarily_unavailable', { detail: 'This hub isn’t serving yet.' });
    }
    const minted = deps.mint(currentAuditActor()?.actor);
    auditLinkChange({
      action: 'hub.relay.link_code.create',
      operation: 'create',
      summary: 'Made a code to link a computer',
      outcome: 'ok',
      target: { type: 'hub', id: origin },
    });
    c.header('Cache-Control', 'no-store');
    return c.json({
      linkCode: formatRelayLinkCode(minted.code, origin),
      expiresAt: new Date(minted.expiresAt).toISOString(),
    });
  });

  router.delete('/:computerId', async (c) => {
    const computerId = c.req.param('computerId');
    const name = deps.record(computerId)?.computerName;
    const removed = await deps.forget(computerId);
    // An unknown computer answers the plain /api 404, so a caller cannot probe
    // which computers this hub has linked.
    if (!removed) return apiNotFound(c);
    auditLinkChange({
      action: 'hub.relay.computer.unlink',
      operation: 'remove',
      summary: 'Unlinked a computer',
      outcome: 'ok',
      target: { type: 'computer', id: computerId, ...(name ? { name } : {}) },
    });
    return c.body(null, 204);
  });
}

/**
 * A person's own chat whose account is out (DOR-5190, decided Q3): admission
 * refuses the turn rather than spend it on an account that cannot take it, and
 * the computer writes the chat's usage limit here, the same record a runtime
 * writes when a turn runs into its limit (`session_limits`, plan `ask`). The
 * chat's live stream hears it, so the composer offers today's continue choices
 * (continue on another account, or wait), and the out-of-usage flow plans it
 * as any new limit.
 *
 * A limit the chat already holds is left as it is: its own episode stands.
 *
 * @module services/session/turn-port/chat-account-out
 */
import type { ChatAccountOutRequest } from '@dorkos/shared/turn-account';
import type { SessionLimit } from '@dorkos/shared/schemas';
import type { SessionEvent } from '@dorkos/shared/session-stream';
import { logger } from '../../../lib/logger.js';
import { getSessionLimitStore } from '../fleet/session-limit-store.js';
import { planNewLimit } from '../fleet/limit-plans.js';
import { peekProjector } from '../session-state-projector.js';

/** What the record reads about the chat's account: its folder and its rejected window. */
export interface OutAccount {
  /** The account's folder, or `null` when unknown. */
  path: string | null;
  /** The window that rejected work and when it resets, when the ledger knows. */
  limit?: { window: string; resetsAt: string | null } | null;
}

/** The window a limit names when nothing said which one ran out. */
const UNKNOWN_WINDOW = 'unknown';

/**
 * Write the chat's limit, once, and tell its live stream. Never throws: the
 * limit is the composer's cue only, and the run already ended saying why.
 *
 * @param request - The chat, its account and when that account is usable again.
 * @param accountOf - The account's folder and window by its id (the usage
 *   ledger, which startup reads), or `undefined` when unknown.
 * @param now - The moment admission refused the turn.
 */
export function recordChatAccountOut(
  request: ChatAccountOutRequest,
  accountOf: (accountId: string) => OutAccount | undefined,
  now = new Date()
): void {
  try {
    writeLimit(request, accountOf, now);
  } catch (err) {
    logger.warn('[turn-port] could not write the usage limit of a chat whose account is out', {
      sessionId: request.sessionId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/** The write itself; {@link recordChatAccountOut} keeps its failures from its caller. */
function writeLimit(
  request: ChatAccountOutRequest,
  accountOf: (accountId: string) => OutAccount | undefined,
  now: Date
): void {
  const store = getSessionLimitStore();
  if (!store || store.get(request.sessionId)) return;
  const account = accountOf(request.accountId);

  const since = now.toISOString();
  const limit: SessionLimit = {
    accountId: request.accountId,
    window: account?.limit?.window ?? UNKNOWN_WINDOW,
    resetsAt: request.resetsAt ?? account?.limit?.resetsAt ?? null,
    since,
    plan: { mode: 'ask' },
    scope: 'account',
    state: 'limited',
  };
  store.upsert({
    sessionId: request.sessionId,
    limit,
    scope: 'account',
    accountPath: account?.path ?? null,
  });
  const projector = peekProjector(request.sessionId);
  // An open stream plans it as any new limit; with none, it is planned here.
  const event: Omit<Extract<SessionEvent, { type: 'status_change' }>, 'seq'> = {
    type: 'status_change',
    status: { limit },
  };
  if (projector) projector.ingest(event);
  else void planNewLimit(request.sessionId, since);
}

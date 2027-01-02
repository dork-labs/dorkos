/**
 * Sign-ins, sign-outs, accounts and API keys in the audit log (spec
 * `audit-trail` PR2).
 *
 * Better Auth keeps the current state (a session row, a key row) and no
 * history, so these hooks write the history. Two kinds of row, split the way
 * the spec's privacy line splits them:
 *
 * | Event                                   | Visibility | Why |
 * | --------------------------------------- | ---------- | --- |
 * | signed in, signed out, sign-in failed   | `admins`   | it carries where from (address, browser) |
 * | account created, API key created/revoked | `space`   | an action; no address recorded |
 *
 * The auth handler is mounted before the request audit scope exists, so every
 * row names its actor explicitly. A failed sign-in names nobody: the attempt is
 * the fact, and recording the address someone typed would put a guess at a
 * person into a log that is kept forever.
 *
 * @module services/core/auth/auth-audit
 */
import { createAuthMiddleware, isAPIError } from 'better-auth/api';
import { recordAudit, auditTrail } from '../../record/audit/audit-trail.js';

/** The fields of a stored session row these hooks read. */
interface SessionRow {
  id?: string;
  userId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
  expiresAt?: Date | string | null;
}

/**
 * Why a session row was deleted, as the log names it. Better Auth deletes a
 * session for four reasons and fires the same hook for all of them: a person
 * signed out, a session was revoked (one, all, or all others), or an expired
 * session was cleaned up when it was next read.
 *
 * @param session - The deleted row.
 * @param path - The Better Auth endpoint that deleted it, when there was one.
 */
export function sessionEndReason(
  session: SessionRow,
  path: string | undefined
): { action: string; summary: string } {
  if (session.id && signedOutFromDevices.delete(session.id)) {
    return { action: 'auth.device_signed_out', summary: 'A device was signed out' };
  }
  const expiresAt = session.expiresAt ? new Date(session.expiresAt) : undefined;
  if (expiresAt && expiresAt.getTime() <= Date.now()) {
    return { action: 'auth.session_expired', summary: 'A sign-in expired' };
  }
  if (path === '/sign-out') return { action: 'auth.signed_out', summary: 'Signed out' };
  if (path?.startsWith('/revoke')) {
    return { action: 'auth.session_revoked', summary: 'A sign-in was revoked' };
  }
  return { action: 'auth.session_ended', summary: 'A sign-in ended' };
}

/**
 * Sessions the devices list is about to sign out (`routes/devices.ts`), so the
 * one row their deletion writes says so. Better Auth gives a delete outside its
 * own endpoints no path to tell it by.
 */
const signedOutFromDevices = new Set<string>();

/**
 * Mark a session as signed out from the devices list, just before deleting it.
 *
 * @param sessionId - The session about to be deleted.
 */
export function markSignedOutFromDevices(sessionId: string): void {
  signedOutFromDevices.add(sessionId);
}

/**
 * Take back {@link markSignedOutFromDevices} for a session that was not deleted.
 *
 * @param sessionId - The session still there.
 */
export function unmarkSignedOutFromDevices(sessionId: string): void {
  signedOutFromDevices.delete(sessionId);
}

/** Where a session came from, for an `admins` row. */
function whereFrom(session: SessionRow): { ip?: string; userAgent?: string } {
  return {
    ...(session.ipAddress ? { ip: session.ipAddress } : {}),
    ...(session.userAgent ? { userAgent: session.userAgent } : {}),
  };
}

/**
 * Record a sign-in: a session row was created.
 *
 * @param session - The new session.
 */
export function recordSignedIn(session: SessionRow): void {
  const trail = auditTrail();
  if (!trail) return;
  recordAudit({
    actor: trail.accounts.forUser(session.userId),
    source: { surface: 'app', ...whereFrom(session) },
    action: 'auth.signed_in',
    operation: 'auth',
    target: { type: 'account', id: session.userId },
    outcome: 'ok',
    summary: 'Signed in',
    visibility: 'admins',
  });
}

/**
 * Record a session ending: a session row was deleted, by a sign-out, a
 * revocation, or the clean-up of an expired one ({@link sessionEndReason}).
 *
 * @param session - The ended session.
 * @param path - The Better Auth endpoint that deleted it, when there was one.
 */
export function recordSessionEnded(session: SessionRow, path?: string): void {
  const trail = auditTrail();
  if (!trail) return;
  const { action, summary } = sessionEndReason(session, path);
  recordAudit({
    actor: trail.accounts.forUser(session.userId),
    source: { surface: 'app', ...whereFrom(session) },
    action,
    operation: 'auth',
    target: { type: 'account', id: session.userId },
    outcome: 'ok',
    summary,
    visibility: 'admins',
  });
}

/**
 * Record a sign-in refused by DorkOS's own attempt limit, before Better Auth
 * saw it (`middleware/auth-rate-limit.ts`). Names nobody, like any failed
 * sign-in.
 *
 * @param userAgent - The client that tried, when it said.
 */
export function recordSignInRateLimited(userAgent?: string): void {
  const trail = auditTrail();
  if (!trail) return;
  recordAudit({
    actor: trail.accounts.unidentified('Someone signing in'),
    source: { surface: 'app', ...(userAgent ? { userAgent } : {}) },
    action: 'auth.sign_in_rate_limited',
    operation: 'auth',
    outcome: 'refused',
    summary: 'A sign-in was refused: too many attempts',
    visibility: 'admins',
  });
}

/** A change to how the owner's sign-ins are proved or what a device may do (DOR-3647, DOR-4744). */
export type SignInTrustChange =
  | 'network-sign-in-approved'
  | 'device-runs-agents-on'
  | 'device-runs-agents-off'
  | 'passkey-added'
  | 'passkey-added-here'
  | 'authenticator-added'
  | 'factor-removed';

/** The audit action and the line Activity shows, per change. */
const TRUST_CHANGES: Record<SignInTrustChange, { action: string; summary: string }> = {
  'network-sign-in-approved': {
    action: 'auth.network_sign_in_approved',
    summary: 'A sign-in from your network was approved on this computer',
  },
  'device-runs-agents-on': {
    action: 'auth.device_runs_agents_on',
    summary: 'A device on your network was allowed to run agents',
  },
  'device-runs-agents-off': {
    action: 'auth.device_runs_agents_off',
    summary: 'A device on your network can no longer run agents',
  },
  'passkey-added-here': {
    action: 'auth.passkey_added',
    summary: 'A passkey was added on this computer',
  },
  'passkey-added': { action: 'auth.passkey_added', summary: 'A passkey was added' },
  'authenticator-added': {
    action: 'auth.authenticator_added',
    summary: 'An authenticator app was added',
  },
  'factor-removed': { action: 'auth.factor_removed', summary: 'A sign-in check was removed' },
};

/**
 * Record a change to how the owner's sign-ins are proved, or what one device
 * may do. Never a code, a secret or a key.
 *
 * @param userId - The owner who made it.
 * @param change - What changed.
 */
export function recordSignInTrustChange(userId: string, change: SignInTrustChange): void {
  const trail = auditTrail();
  if (!trail) return;
  const { action, summary } = TRUST_CHANGES[change];
  recordAudit({
    actor: trail.accounts.forUser(userId),
    source: { surface: 'app' },
    action,
    operation: 'auth',
    target: { type: 'account', id: userId },
    outcome: 'ok',
    summary,
    visibility: 'space',
  });
}

/**
 * Record the owner's account being created, and link the install id the log
 * named them by until now to the new account id, so their history reads as one
 * account (spec `audit-trail` §3.2).
 *
 * @param user - The new account.
 */
export function recordAccountCreated(user: { id: string; name: string }): void {
  const trail = auditTrail();
  if (!trail) return;
  recordAudit({
    actor: { accountId: user.id, kind: 'person', name: user.name || 'Owner' },
    source: { surface: 'app' },
    action: 'account.linked',
    operation: 'create',
    target: { type: 'account', id: user.id, name: user.name || 'Owner' },
    outcome: 'ok',
    change: [{ field: 'accountId', before: trail.accounts.installAccountId(), after: user.id }],
    summary: 'Created the owner of this DorkOS',
  });
}

/** What an API-key endpoint returned that names the key. */
interface ApiKeyRecord {
  id?: unknown;
  name?: unknown;
  userId?: unknown;
}

/**
 * Better Auth's `hooks.after`: record failed sign-ins and API keys being
 * created or revoked. Everything else passes through untouched.
 */
export const authAuditAfterHook = createAuthMiddleware(async (ctx) => {
  const trail = auditTrail();
  if (!trail) return;
  const returned = ctx.context.returned;
  const failed = isAPIError(returned);

  if (ctx.path.startsWith('/sign-in')) {
    if (!failed) return; // a success is the session row's own hook
    const userAgent = ctx.request?.headers.get('user-agent');
    recordAudit({
      actor: trail.accounts.unidentified('Someone signing in'),
      source: { surface: 'app', ...(userAgent ? { userAgent } : {}) },
      action: 'auth.sign_in_failed',
      operation: 'auth',
      outcome: 'refused',
      summary: 'A sign-in failed',
      visibility: 'admins',
    });
    return;
  }

  if (failed) return;
  const userId = ctx.context.session?.user.id;
  if (ctx.path === '/api-key/create') {
    const key = (returned ?? {}) as ApiKeyRecord;
    const owner = typeof key.userId === 'string' ? key.userId : userId;
    if (typeof key.id !== 'string' || !owner) return;
    recordAudit({
      actor: trail.accounts.forUser(owner),
      source: { surface: 'app' },
      action: 'api_key.created',
      operation: 'create',
      target: {
        type: 'api-key',
        id: key.id,
        ...(typeof key.name === 'string' ? { name: key.name } : {}),
      },
      outcome: 'ok',
      summary: `Created an API key${typeof key.name === 'string' ? ` named ${key.name}` : ''}`,
    });
    return;
  }
  if (ctx.path === '/api-key/delete') {
    const keyId = (ctx.body as { keyId?: unknown } | undefined)?.keyId;
    if (typeof keyId !== 'string' || !userId) return;
    recordAudit({
      actor: trail.accounts.forUser(userId),
      source: { surface: 'app' },
      action: 'api_key.revoked',
      operation: 'remove',
      target: { type: 'api-key', id: keyId },
      outcome: 'ok',
      summary: 'Revoked an API key',
    });
  }
});

/**
 * Resolve which account a SESSION is bound to, so a re-login started from that
 * session signs the right one back in (DOR-1651).
 *
 * The client cannot answer this. `Session.account` on the session list is
 * derived from the transcript on disk, so it is absent for exactly the session
 * that most needs it: one whose FIRST turn failed on a bad credential, before
 * anything was written. An agent pinned to a second account would then re-auth
 * the default account, report success, and fail again — the DOR-1652 bug one
 * rung down. The server owns the launch ladder, so the server answers.
 *
 * @module services/runtimes/connect/resolve-session-account
 */
import { CREDITS_ACCOUNT_ID } from '@dorkos/shared/account-usage';
import { logger } from '../../../lib/logger.js';
import { DEFAULT_CWD } from '../../../lib/resolve-root.js';
import { runtimeRegistry } from '../../core/runtime-registry.js';
import { runtimeFacts } from '../agent-facts.js';

/**
 * A runtime that can name the account one of its sessions runs on.
 *
 * Structural rather than a widened `AgentRuntime`: accounts are a
 * Claude-Code-only concept, and every other runtime would have to implement a
 * method meaning nothing to it.
 */
interface AccountAwareRuntime {
  /** The absolute config directory this session runs and bills on. */
  accountRootForSession(sessionId: string, projectDir: string): Promise<string | null>;
  /** The same answer for a session a person picked an account for. */
  checkLaunchAccount?(
    sessionId: string,
    projectDir: string,
    hintId: string
  ): Promise<{ ok: true; root: string } | { ok: false }>;
}

/** Whether this runtime can name a session's account. */
function isAccountAware(runtime: unknown): runtime is AccountAwareRuntime {
  return (
    typeof runtime === 'object' &&
    runtime !== null &&
    typeof (runtime as AccountAwareRuntime).accountRootForSession === 'function'
  );
}

/**
 * The account root a session is bound to, or `undefined` when there is no
 * honest answer — an unknown session, a runtime with no account concept, or a
 * lookup that failed.
 *
 * An unresolved target is refused by the login route; it never picks another account.
 *
 * @param sessionId - The session whose account is wanted.
 * @param pickedId - The account a person picked for it, while no turn has
 *   finished there: its next send goes on that one (DOR-5849). DorkOS credits
 *   have no sign-in of their own, so they are passed over.
 */
export async function resolveAccountRootForSession(
  sessionId: string,
  pickedId?: string
): Promise<string | undefined> {
  try {
    const runtime = await runtimeRegistry.resolveForSession(sessionId);
    if (!isAccountAware(runtime)) return undefined;
    // A chat that recorded no agent runs in its own folder, not the default (DOR-5038).
    const projectDir =
      (await runtimeRegistry.getSessionAgentPath(sessionId)) ??
      runtimeFacts().folderOfChat(sessionId) ??
      DEFAULT_CWD;
    if (pickedId && pickedId !== CREDITS_ACCOUNT_ID && runtime.checkLaunchAccount) {
      const launch = await runtime.checkLaunchAccount(sessionId, projectDir, pickedId);
      return launch.ok ? launch.root : undefined;
    }
    // `null`: no account may work in the session's project, so there is no
    // account of its own to sign into.
    return (await runtime.accountRootForSession(sessionId, projectDir)) ?? undefined;
  } catch (err) {
    // An unregistered runtime, a session with no binding row, an unreadable
    // manifest: none of these are worth refusing a sign-in over.
    logger.warn('[Connect] could not resolve the session account', {
      sessionId,
      error: err instanceof Error ? err.message : String(err),
    });
    return undefined;
  }
}

/**
 * The env seam where an agent's minted identity token enters a spawned session
 * (spec `agent-trust` §3.1).
 *
 * This mirrors `services/core/credential-env.ts` deliberately: a runtime calls
 * one resolver per spawn and spreads the returned fragment into the child env.
 * The token rides the PROCESS env rather than the context-builder's prompt
 * block, so it never enters the model's context or the session transcript — it
 * is a credential for the tools the agent runs (`dorkos call ...`), not
 * information for the model to read.
 *
 * Every failure path returns `{}`. A session that cannot be attributed must
 * still run exactly as it does today; identity is never required.
 *
 * @module services/core/agent-identity/agent-token-env
 */
import { auditTrail, recordAudit } from '../../record/audit/audit-trail.js';
import { credentialRef } from '../../record/audit/account-ids.js';
import { readManifest } from '@dorkos/shared/manifest';

import { logger } from '../../../lib/logger.js';
import {
  forgetAgentTokens,
  getAgentIdentityService,
  holdTokenChat,
  type AgentIdentity,
} from './agent-identity-service.js';
import type { CapabilityInvocationContext } from '../capabilities/index.js';
import {
  AGENT_TOKEN_ENV_VAR,
  createInSessionContextResolver as resolveInSessionContext,
  type HomeResolution,
} from '@dorkos/shared/agent-facts';

export { AGENT_TOKEN_ENV_VAR };

/**
 * Mint a fresh identity token for the agent rooted at `agentPath` and return it
 * as a one-key env fragment for the spawn env.
 *
 * A new token is minted per spawn because a stored hash cannot be reversed to
 * re-issue an existing secret; previously minted tokens stay valid, so
 * concurrent sessions for the same agent never invalidate each other (see
 * `agent-identity-service.ts`).
 *
 * The token names the agent and nothing more: what it may do is its
 * permissions, which the gate reads fresh off `.dork/agent.json` on every call.
 *
 * Returns `{}` — leaving the session unattributed, exactly as today — when the
 * path hosts no registered agent, when the service was never initialized, or
 * when minting fails. Never throws, and never logs the token.
 *
 * @param agentPath - Absolute path to the agent's project directory, or
 *   `undefined` when the session's working directory hosts no registered agent.
 * @param displayName - Human-readable agent name for attribution labels.
 * @returns `{ DORKOS_AGENT_TOKEN }`, or `{}` when no identity applies.
 */
export async function resolveAgentTokenEnv(
  agentPath: string | undefined,
  displayName: string | undefined
): Promise<Record<string, string>> {
  if (!agentPath) return {};

  const service = getAgentIdentityService();
  if (!service) return {};

  try {
    const token = await service.mint({
      agentPath,
      displayName: displayName?.trim() || agentPath,
    });
    // The token's lifecycle in the audit log (spec `audit-trail` PR2): DorkOS
    // minted it, for this agent. Named by a short one-way hash, never itself.
    const trail = auditTrail();
    if (trail) {
      const agent = trail.accounts.agent(agentPath, displayName?.trim() || agentPath);
      recordAudit({
        actor: trail.accounts.system(),
        credential: credentialRef('agent-token', token),
        action: 'agent_token.minted',
        operation: 'create',
        target: { type: 'agent', id: agent.accountId, name: agent.name },
        outcome: 'ok',
        summary: `Gave ${agent.name} a sign-in token for a new chat`,
      });
    }
    return { [AGENT_TOKEN_ENV_VAR]: token };
  } catch (err) {
    // Log the agent, never the token, and let the spawn proceed unattributed.
    logger.warn('[agent-identity] Could not mint a session token', {
      agentPath,
      err: String(err),
    });
    return {};
  }
}

/**
 * A process launched with `env` has started for `chatId`: its token names that
 * chat until the process ends (DOR-5264). The space side's half of the process
 * token port (`runtimes/shared/references/process-token-port.ts`), which
 * `startup/steps/work-graph.ts` wires; pair it with {@link forgetTokenChatOf}.
 * Never throws.
 *
 * @param env - The environment the process is launched with.
 * @param chatId - The chat it runs.
 */
export function holdTokenChatOf(
  env: Readonly<Record<string, string | undefined>> | undefined,
  chatId: string
): void {
  const token = env?.[AGENT_TOKEN_ENV_VAR];
  if (token) holdTokenChat(token, chatId);
}

/**
 * The process launched with `env` has ended: its token names its chat no more,
 * unless another live process holds it too (DOR-5264). Never throws.
 *
 * @param env - The environment the ended process was launched with.
 */
export function forgetTokenChatOf(
  env: Readonly<Record<string, string | undefined>> | undefined
): void {
  const token = env?.[AGENT_TOKEN_ENV_VAR];
  if (token) forgetAgentTokens(token);
}

/**
 * Resolve the structurally known identity for an agent session.
 *
 * Revocation from the trusted identity store wins. Otherwise, the manifest
 * supplies the current per-turn identity, including for OpenCode, which has no
 * identity-token environment seam. This preserves ADR-0043's file source of
 * truth without minting a bearer nobody will use. If the manifest cannot be
 * read, the last active token record is the fail-safe fallback.
 *
 * @param agentPath - Absolute registered-agent directory.
 * @returns The active or revoked identity, or undefined when it cannot be
 *   established safely.
 */
export async function ensureInSessionAgentIdentity(
  agentPath: string | undefined
): Promise<AgentIdentity | undefined> {
  if (!agentPath) return undefined;

  const service = getAgentIdentityService();
  if (!service) return undefined;

  try {
    const recorded = await service.describeAgent(agentPath);
    if (recorded?.inactive === 'revoked') return recorded;

    const manifest = await readManifest(agentPath, logger);
    if (!manifest) return recorded;
    return {
      agentPath,
      displayName: manifest.displayName?.trim() || manifest.name,
      createdAt: manifest.registeredAt,
    };
  } catch (err) {
    logger.debug('[agent-identity] In-session identity lookup failed', {
      agentPath,
      err: String(err),
    });
    return undefined;
  }
}

/**
 * Build the invocation-context resolver for an in-session `dorkos` MCP server.
 *
 * In-session tools run IN PROCESS: the agent calls them from inside its own
 * session, so there is no HTTP request and no `X-DorkOS-Agent` header to
 * resolve. The caller is instead structurally known — it is the agent whose
 * session this is — so identity comes from the session's
 * {@link HomeResolution}: the registered home its working directory resolves
 * to — the folder itself, a room working copy's agent (DOR-2091), or the agent
 * whose repo a worktree or managed checkout belongs to (DOR-2355). This is the same reasoning
 * `senderIdentityOf` uses for Relay.
 *
 * The lookup is memoized for the life of the server instance (one per SDK
 * query), so a session that makes twenty tool calls performs one indexed read,
 * not twenty. It resolves to `undefined` — leaving calls unattributed, exactly
 * as before — when the directory hosts no agent with a live token.
 *
 * **A REFUSED anchor is not "unattributed".** It means the session stands where
 * some agent works and it cannot be established which one (or it is not the one
 * the turn is for). Answering `undefined` there would let a login-off install
 * read the call as the operator's — the DOR-1361 defect on a new axis — so it
 * answers `agentIdentityPresented` with no identity, which every consumer reads
 * as "a machine this surface cannot verify" and refuses.
 *
 * @param anchor - The session's resolved home, or `undefined` when the
 *   server is built without a session (the external/introspection path).
 * @returns A memoized resolver for `registerClaudeCapabilityTools`.
 */
export function createInSessionContextResolver(
  anchor: HomeResolution | undefined
): () => Promise<CapabilityInvocationContext | undefined> {
  return resolveInSessionContext(anchor, describeInSessionAgent);
}

/**
 * Who an agent is, from the identity service, or `undefined` when there is no
 * service. A lookup that fails rejects, so the session's resolver reads that
 * call as nobody's and asks again on the next one, rather than keeping a
 * passing failure as "nobody" (C9b-5). It never fails the agent's tool call:
 * the resolver answers it.
 *
 * @param agentPath - The agent's home.
 */
export async function describeInSessionAgent(
  agentPath: string
): Promise<AgentIdentity | undefined> {
  const service = getAgentIdentityService();
  if (!service) return undefined;
  try {
    return await service.describeAgent(agentPath);
  } catch (err) {
    logger.debug('[agent-identity] In-session identity lookup failed', {
      agentPath,
      err: String(err),
    });
    throw err;
  }
}

/**
 * Enter the audit actor scope for every request (spec `audit-trail` §3.3).
 *
 * Entered right after the agent-identity step of the chain (`http/api-chain.ts`),
 * so it can read what the identity and session gates already decided rather
 * than deciding again. Everything a
 * route or service records while handling the request is attributed to this
 * actor, unless a deeper edge (a tool call) enters a narrower scope.
 *
 * | The caller                                    | Actor                          | Credential   | Surface |
 * | --------------------------------------------- | ------------------------------ | ------------ | ------- |
 * | Presents `X-DorkOS-Agent`, resolved           | that agent                     | agent-token  | `http` (`mcp` on `/mcp`) |
 * | Presents `X-DorkOS-Agent`, not resolved       | `unidentified`                 | agent-token  | same    |
 * | A per-user API key                            | that program (`program`)       | api-key      | same    |
 * | The seeded legacy MCP key                     | `external`, "Legacy MCP key"   | api-key      | same    |
 * | A browser session cookie                      | that account                   | cookie       | `app`   |
 * | The per-install local token on `/mcp`         | `external`, "Local MCP token"  | mcp-local    | `mcp`   |
 * | `MCP_API_KEY` on `/mcp` or A2A                | `external`, "MCP override key" | none         | `mcp`   |
 * | The legacy key still in the config            | `external`, "Legacy MCP key"   | none         | `mcp`   |
 * | Nothing (login off)                           | the owner                      | none         | `app`   |
 *
 * **On an agent computer no request is ever the owner or a person** (DOR-2940):
 * nobody signs in there. An agent is named as above; the local token is
 * `DorkOS` under the name "Local MCP token"; anything else is `DorkOS`. A
 * person's credential, which cannot exist there, is never read.
 *
 * The agent question is asked first, for the reason `lib/caller-principal.ts`
 * gives: an agent may legitimately hold one of the person's API keys.
 *
 * ## Lazy, and why
 *
 * Naming an actor reads the database (the owner account, an agent's mesh id),
 * and most requests are reads that record nothing. So the actor and credential
 * are worked out the first time something asks, and remembered for the rest of
 * the request. Lazy also means a gate that runs AFTER this step (the `/mcp`
 * authorizer sets `c.var.user` itself) is still seen.
 *
 * @module middleware/audit-actor
 */
import type { IncomingHttpHeaders } from 'node:http';
import type { AuditActor, AuditEvent, AuditSurface } from '@dorkos/shared/audit-schemas';
import type { AuditActorContext } from '../services/record/audit/audit-context.js';
import { AGENT_IDENTITY_HEADER, presentsAgentIdentity } from '../lib/http/agent-identity-header.js';
import type { AgentIdentity } from '../services/core/agent-identity/agent-identity-service.js';
import type { RequestUser } from '../services/core/auth/session-gate.js';
import type { PeerCredential } from '../services/core/capabilities/context/caller.js';
import { auditTrail, type AuditTrail } from '../services/record/audit/audit-trail.js';
import { credentialRef } from '../services/record/audit/account-ids.js';
import { isAgentComputer } from '../services/core/server-role/role-checks.js';

/**
 * What the audit scope reads off one request. The chain hands over getters, so
 * the identity fields are read when the actor is first asked for, not when the
 * scope is entered.
 */
export interface AuditedRequest {
  /** The raw request headers, for the agent header. */
  readonly headers: IncomingHttpHeaders;
  /** The request path, which says whether this came in over `/mcp`. */
  readonly path: string;
  /** The identity the session gate (or the `/mcp` authorizer) proved, if any. */
  readonly user: RequestUser | undefined;
  /** The agent the identity step resolved, if any. */
  readonly agentIdentity: AgentIdentity | undefined;
  /** The peer credential the `/mcp` authorizer accepted, if one. */
  readonly mcpPeer: PeerCredential | undefined;
}

/** Who a request is, worked out once, on first use. */
class RequestAuditScope implements AuditActorContext {
  recorded?: boolean;
  private resolved?: { actor: AuditActor; credential?: AuditEvent['credential'] };

  constructor(
    private readonly trail: AuditTrail,
    private readonly request: AuditedRequest,
    readonly surface: AuditSurface
  ) {}

  get actor(): AuditActor {
    return this.resolve().actor;
  }

  get credential(): AuditEvent['credential'] | undefined {
    return this.resolve().credential;
  }

  private resolve(): { actor: AuditActor; credential?: AuditEvent['credential'] } {
    if (!this.resolved) this.resolved = resolveRequestActor(this.trail, this.request);
    return this.resolved;
  }
}

/** The actor and credential behind one request, read off what the gates decided. */
function resolveRequestActor(
  trail: AuditTrail,
  request: AuditedRequest
): { actor: AuditActor; credential?: AuditEvent['credential'] } {
  if (presentsAgentIdentity(request)) {
    const header = request.headers[AGENT_IDENTITY_HEADER];
    const token = Array.isArray(header) ? header[0] : header;
    return {
      actor: trail.accounts.forAgentIdentity(request.agentIdentity),
      // The same reference the token's `agent_token.minted` row carries, so a
      // use can be matched to the session it was minted for.
      ...(token ? { credential: credentialRef('agent-token', token) } : {}),
    };
  }
  if (isAgentComputer()) {
    return request.mcpPeer === 'local-token'
      ? {
          actor: trail.accounts.system('Local MCP token'),
          credential: credentialRef('mcp-local', 'local-token'),
        }
      : { actor: trail.accounts.system() };
  }
  const user = request.user;
  if (user?.credential === 'api-key') {
    const keyId = user.credentialId;
    // A key with no record id names no program: recorded as nobody, never its owner.
    if (!keyId) return { actor: trail.accounts.unidentified('Unidentified caller') };
    return {
      // A key is the program it names, never its owner (spec `send-to-an-agent`
      // §8.4); the seeded legacy MCP key is a peer.
      actor: user.legacyMcpKey
        ? trail.accounts.peer('legacy-key')
        : trail.accounts.program(user.userId, keyId),
      credential: credentialRef('api-key', keyId),
    };
  }
  if (user) {
    return {
      actor: trail.accounts.forUser(user.userId),
      credential: credentialRef('cookie', user.userId),
    };
  }
  if (request.mcpPeer) {
    return {
      actor: trail.accounts.peer(request.mcpPeer),
      ...(request.mcpPeer === 'local-token'
        ? { credential: credentialRef('mcp-local', 'local-token') }
        : {}),
    };
  }
  return { actor: trail.accounts.owner() };
}

/**
 * The audit scope for one request, or `undefined` when no trail is set up.
 * Nothing is read from the database until the scope's actor is first asked for.
 *
 * @param request - What the scope reads; see {@link AuditedRequest}.
 */
export function auditActorForRequest(request: AuditedRequest): AuditActorContext | undefined {
  const trail = auditTrail();
  if (!trail) return undefined;
  const viaMcp = request.path === '/mcp' || request.path.startsWith('/mcp/');
  const programmatic = presentsAgentIdentity(request) || request.user?.credential === 'api-key';
  const surface: AuditSurface = viaMcp ? 'mcp' : programmatic ? 'http' : 'app';
  return new RequestAuditScope(trail, request, surface);
}

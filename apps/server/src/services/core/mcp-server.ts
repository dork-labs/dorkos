import { MCP_SERVER_OPTIONS } from './capabilities/mcp-input/limits.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AgentToolDeps } from './agent-tool-kit/agent-tool-kit.js';
import { resolveSenderIdentity } from '../runtimes/claude-code/mcp-tools/relay-helpers.js';
import { registerAccountTools } from './external-mcp/account-tools.js';
import { registerSessionTools } from './external-mcp/session-tools.js';
import { registerRelayTools } from './external-mcp/relay-tools.js';
import { registerBindingTools } from './external-mcp/binding-tools.js';
import { registerMeshTools } from './external-mcp/mesh-tools.js';
import { registerAgentAndExtensionTools } from './external-mcp/agent-extension-tools.js';
import { registerDorkOsResources } from './mcp-resources/index.js';
import type { MarketplaceMcpDeps } from '../marketplace-mcp/marketplace-mcp-tools.js';
import { registerCapabilitiesAsMcpTools } from './external-mcp/capability-mcp-tools.js';
import { composeDorkOsCapabilityRegistry } from './self-description/dorkos-registry.js';
import type { CapabilityRegistry } from './capabilities/index.js';
import type { AgentIdentity } from './agent-identity/agent-identity-service.js';
import { logger } from '../../lib/logger.js';
import { SERVER_ICONS } from './mcp-tool-metadata.js';
import { gatedToolRegistrar } from './mcp-tool-gate.js';

/** Who is calling the outside `/mcp` server, as its auth resolved them. */
export interface ExternalMcpCaller {
  /** The agent its token resolved to. */
  readonly identity?: AgentIdentity;
  /** The signed-in person the surface verified. */
  readonly userId?: string;
  /** Whether an `X-DorkOS-Agent` header was there at all, resolved or not. */
  readonly agentIdentityPresented?: boolean;
}

/**
 * The caller facts every call on the outside `/mcp` server carries, and the one its
 * tool list is built for (spec `member-checks` §7.4): the capability tools, the hand
 * tools, the catalog resource and the list's member filter all read this, so a list
 * and a call on this server cannot be built from two different sets of facts.
 *
 * @param caller - Who is calling, as the request's auth resolved them.
 */
export function externalMcpCallerFacts(caller: ExternalMcpCaller): {
  identity?: AgentIdentity;
  userId?: string;
  agentIdentityPresented?: true;
} {
  return {
    ...(caller.identity ? { identity: caller.identity } : {}),
    ...(caller.agentIdentityPresented ? { agentIdentityPresented: true as const } : {}),
    ...(caller.userId ? { userId: caller.userId } : {}),
  };
}

/**
 * Create the external MCP server instance with all DorkOS tools registered.
 *
 * Uses the `@modelcontextprotocol/sdk` McpServer API (Streamable HTTP transport).
 * This is the external counterpart to `createDorkOsToolServer()` which uses the
 * Claude Agent SDK for internal agent tool injection.
 *
 * All tools are always registered regardless of feature flag state. Feature-guarded
 * handlers already return descriptive errors when their service is disabled.
 *
 * Every tool is registered via `registerTool()` (not the deprecated `tool()`
 * overloads) so it carries `ToolAnnotations` (`readOnlyHint`,
 * `destructiveHint`, `idempotentHint`, `openWorldHint`) — see
 * `mcp-tool-metadata.ts` for the annotation presets and the PR description
 * for the full per-tool matrix. Registration itself is split by domain into
 * `external-mcp/*.ts` (account, session, relay, binding, mesh, agent+extension) so
 * this file stays a thin composer rather than a 700+ line registration
 * dispatch table. A handful of read/list tools with an exact existing Zod
 * schema also declare `outputSchema` and return matching `structuredContent`
 * (via `structuredJsonContent()` in the shared handlers).
 *
 * The operator, marketplace, and self-description tool surfaces are generated
 * from the Capability Registry: {@link registerCapabilitiesAsMcpTools} walks the
 * registry once and registers every capability advertised on the `external`
 * server (operator + marketplace + `list_capabilities`). The registry is either
 * the shared boot-composed one passed in `registry`, or — when omitted, e.g. in
 * unit tests — composed on the spot from `deps` and `marketplaceDeps` via
 * {@link composeDorkOsCapabilityRegistry}. The marketplace surface is included
 * only when `marketplaceDeps` is present, so a relay-disabled instance simply
 * omits those capabilities from the registry (and thus the tool list).
 *
 * The read-only `dorkos://` resources (sessions, agents, skills, capabilities)
 * come from {@link registerDorkOsResources}, the SAME call the in-session tool
 * server makes (`services/core/mcp-resources/`), so neither surface can drift
 * ahead of the other. That module also documents the auth posture and why
 * `resources.listChanged` is advertised as `false`; this server is stateless per
 * request (a fresh `McpServer` per `/mcp` call, see the router in `index.ts`), so
 * it could never deliver such a push anyway.
 *
 * @param deps - Service dependencies shared with the internal tool path
 * @param marketplaceDeps - Optional marketplace dependency bundle. When
 *   provided, the marketplace capabilities join the registry (and the tool list).
 * @param registry - The shared boot-composed capability registry. When omitted
 *   (unit tests), one is composed on the spot from `deps` + `marketplaceDeps`.
 * @param identity - The calling agent's resolved identity, when the request
 *   carried an `X-DorkOS-Agent` token. This server is rebuilt per request, so
 *   the identity is captured by every capability tool handler it registers and
 *   the resulting invocations are attributed to that agent.
 * @param userId - The signed-in person behind the call, when the surface
 *   verified one. Its ABSENCE is a distinct fact from "the owner".
 * @param agentIdentityPresented - Whether an `X-DorkOS-Agent` header was there
 *   at all, resolved or not. Carried SEPARATELY from `identity` because a token
 *   this machine has no record of leaves that empty while still meaning a
 *   machine is calling — see `CapabilityInvocationContext.agentIdentityPresented`
 *   (DOR-1361). A revoked or expired token is no longer such a case: it fills
 *   `identity` with an `inactive` mark instead (DOR-486).
 * @param hiddenToolNames - Tools this caller is not shown because their
 *   permission resolves to Blocked (spec `agent-permissions` D15): the calling
 *   agent's own settings when it identified itself, the defaults otherwise.
 */
export function createExternalMcpServer(
  deps: AgentToolDeps,
  marketplaceDeps?: MarketplaceMcpDeps,
  registry?: CapabilityRegistry,
  identity?: AgentIdentity,
  userId?: string,
  agentIdentityPresented?: boolean,
  hiddenToolNames?: ReadonlySet<string>
): McpServer {
  const server = new McpServer(
    {
      name: 'dorkos',
      version: '1.0.0',
      icons: SERVER_ICONS,
    },
    MCP_SERVER_OPTIONS
  );

  // The external /mcp surface has no per-session context, so every relay send
  // acts as a single, server-controlled external principal — the LLM never
  // asserts its own `from`.
  const relayIdentity = resolveSenderIdentity(deps, undefined);

  // Every hand-registered tool goes on through the gated registrar, never onto
  // `server` directly: that is what puts the permission tier in front of each one
  // (DOR-468). The per-domain functions take a `ToolRegistrar`, so a new domain
  // file has nothing ungated to register against.
  // A tool Blocked for this caller is gated and built but not listed (spec
  // `agent-permissions` D15); the request tool reaches it through the reach.
  const facts = externalMcpCallerFacts({ identity, userId, agentIdentityPresented });
  const registrar = gatedToolRegistrar(server, identity, hiddenToolNames, facts);
  registerAccountTools(registrar, deps);
  registerSessionTools(registrar, deps, identity);
  registerRelayTools(registrar, deps, relayIdentity);
  registerBindingTools(registrar, deps);
  // Who this request is from: the mesh tools and the agent resources read by it.
  registerMeshTools(registrar, deps, facts);
  registerAgentAndExtensionTools(registrar, deps);

  // ── Registry-backed tools (operator + marketplace + self-description) ─────
  const capabilityRegistry =
    registry ??
    composeDorkOsCapabilityRegistry({
      logger,
      operatorDeps: deps,
      ...(marketplaceDeps && { marketplaceDeps }),
    });
  // All three facts ride, and the absence of each is a fact too: a capability
  // that acts on somebody's own data reads `userId` to know WHICH person is
  // asking, and reads its absence as "this surface could name nobody" rather
  // than as "the owner" (see `CapabilityInvocationContext.userId`).
  //
  // `agentIdentityPresented` rides on its own, and that is the whole of DOR-1361
  // on this surface: an agent whose token resolves to nothing signs in as nobody,
  // so it produces neither of the other two facts, and without this one
  // `callerAuthor` would answer with the install owner.
  //
  // The hand-registered tools this server built ride along too, for the request
  // tool alone (the registry forwards them only to a `forwardsApproval`
  // capability), so an agent can ask past a Blocked one.
  const caller = { ...facts, handTools: registrar.reach };
  registerCapabilitiesAsMcpTools(server, capabilityRegistry, 'external', caller, hiddenToolNames);

  // ── Read-only resources ──────────────────────────────────────────────────
  // Same call the in-session server makes. This surface has no per-request `cwd`
  // to key on, so reads are scoped to the server's own default project.
  // The agent resources read by who is calling; the catalog resource shows this
  // caller what its calls may use (member-checks §7.4).
  registerDorkOsResources(server, deps, capabilityRegistry, deps.defaultCwd, facts, () => caller);

  return server;
}

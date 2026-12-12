/**
 * One call from Claude Code's in-session server, as the registry runs it (spec
 * `computer-side-starts-alone` §5.1, C11 and C11-2b).
 *
 * The caller facts a session's calls carry, the in-session hold, and the one
 * registry call they go into, shared by the two ways a call reaches the
 * registry: through the tools port (`registry-tool-source.ts`, the in-process
 * caller) and, for a session whose identity is no registered agent, straight
 * from the in-session tool set (`in-session-tools.ts`). Both build exactly the
 * same facts, because both build them here.
 *
 * @module startup/agent-tool-reach/in-session-call
 */
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { McpServerId } from '@dorkos/shared/capabilities';
import { clampModeToCeiling } from '@dorkos/shared/permission-semantics';
import { logger } from '../../lib/logger.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../services/runtimes/claude-code/runtime-constants.js';
import type { FrozenTurnLevel } from '../../services/runs/turn-levels/run-turn-levels.js';
import type { AgentToolDeps } from '../../services/core/agent-tool-kit/agent-tool-kit.js';
import { createInSessionContextResolver } from '../../services/core/agent-identity/index.js';
import type {
  CapabilityDefinition,
  CapabilityInvocationContext,
  CapabilityRegistry,
} from '../../services/core/capabilities/index.js';
import {
  invokeCapabilityAsMcpResult,
  type InSessionSurface,
} from '../../services/core/capabilities/mcp-projection.js';
import type { CapabilityHoldSession } from '../../services/core/capabilities/capability-approval-hold.js';
import type { ApprovalService } from '../../services/core/approvals/index.js';
import { readsCallerConnections } from '../../services/connectors/runtime-capability-scope.js';
import { inSessionCallerFacts } from '../../services/runtimes/agent-facts.js';
import {
  bindsOpenerWhenAvailable,
  requiresDocPrincipal,
} from '../../services/runtimes/doc-principal-policy.js';
import type {
  InSessionToolSession,
  InSessionToolTurn,
} from '../../services/runtimes/claude-code/mcp-tools/index.js';

/**
 * The in-session seam: the live session inline cards are rendered into, plus the
 * approval primitive a destructive hold waits on (DOR-939). Absent on the
 * external `/mcp` surface and in tests, which then keep the token/poll flow and
 * draw no cards (DOR-1004).
 */
export interface InSessionCapabilityHold {
  /** The live session whose event queue carries the inline cards. */
  session: CapabilityHoldSession;
  /**
   * The approval primitive — reads the card, waits for the decision, and owns the
   * single-delivery claim while it waits (spec `approval-verdict-delivery`).
   */
  approvals: Pick<
    ApprovalService,
    'awaitDecision' | 'getPending' | 'claimVerdictDelivery' | 'releaseVerdictDelivery'
  >;
  /**
   * Whether nobody can answer a card inside the current turn, read per call
   * (spec `agent-permissions` D6). Handed on to the hold, which then does not.
   */
  unattended?: () => boolean;
}

/** Resolves the caller facts one call carries, told the capability id and the call's signal. */
export type InSessionCallFacts = (
  capabilityId: string,
  signal?: AbortSignal
) => Promise<CapabilityInvocationContext | undefined>;

/** How one in-session call reaches the registry. */
export interface InSessionCallHow {
  /** The caller facts, resolved per call; omitted in tests, which invoke unattributed. */
  readonly facts?: InSessionCallFacts;
  /** The in-session hold, when the session can hold. */
  readonly hold?: Omit<InSessionSurface, 'signal'>;
  /**
   * The server whose list the tool is on, carried so the request tool reaches
   * only what this surface lists (spec D8). None for a connection tool, which
   * is on no ordinary list.
   */
  readonly mcpServer?: McpServerId;
}

/**
 * Run one in-session call through the registry, which validates, gates,
 * audits and invokes it.
 *
 * @param registry - The composed capability registry.
 * @param capability - The capability the listed name stands for.
 * @param args - The arguments, as the SDK checked them.
 * @param how - The caller facts, the hold and the server the tool is listed on.
 * @param signal - The SDK's per-call signal, when it sends one.
 */
export async function invokeInSessionCapability(
  registry: CapabilityRegistry,
  capability: CapabilityDefinition,
  args: unknown,
  how: InSessionCallHow,
  signal: AbortSignal | undefined
): Promise<CallToolResult> {
  const facts = await how.facts?.(capability.id, signal);
  return invokeCapabilityAsMcpResult(
    registry,
    capability.id,
    args,
    how.mcpServer ? { ...facts, mcpServer: how.mcpServer } : facts,
    // The per-call hold surface: the hold plus the SDK's signal for this call.
    how.hold ? { ...how.hold, ...(signal ? { signal } : {}) } : undefined
  );
}

/**
 * The caller facts a session's calls carry (member-checks §7.4), resolved per
 * call: the session's agent, its chat, Claude Code's live facts of the chat,
 * and the turn's principal for the tools that act as it.
 *
 * @param turn - The server build, with the session read live.
 */
export function inSessionCallFacts(
  turn: InSessionToolTurn
): (capabilityId: string, signal?: AbortSignal) => Promise<CapabilityInvocationContext> {
  const { session, sessionId } = turn;
  // One resolver for the whole server, so the session's identity is looked up
  // once and the list and every call cannot disagree about who is calling.
  const resolveContext = createInSessionContextResolver(turn.identity);
  return async (capabilityId, signal) => {
    const invocation: CapabilityInvocationContext = {
      ...inSessionCallerFacts(await resolveContext(), session, sessionId),
      ...turn.liveFacts(),
      ...(signal ? { signal } : {}),
    };
    const connectorTurn = session?.connectorTurn;
    if (!connectorTurn) return invocation;
    if (connectorTurn.isConnectorCapabilityId(capabilityId) || requiresDocPrincipal(capabilityId)) {
      signal?.throwIfAborted();
      const serverPrincipal = await connectorTurn.resolvePrincipal();
      signal?.throwIfAborted();
      return { ...invocation, serverPrincipal };
    }
    // `control_ui` records this agent as the opener of a session document it
    // opens, from the verified turn and never from its arguments. Optional: a
    // turn that cannot resolve one still drives the window, with no opener.
    if (bindsOpenerWhenAvailable(capabilityId)) {
      const serverPrincipal = await connectorTurn.resolvePrincipal().catch((err: unknown) => {
        logger.debug('[mcp-tools] control_ui runs without an opener: no turn principal', {
          error: err instanceof Error ? err.message : String(err),
        });
        return undefined;
      });
      signal?.throwIfAborted();
      return serverPrincipal ? { ...invocation, serverPrincipal } : invocation;
    }
    // `connector_recommend` reads the caller's own granted connections to say
    // what is already connected; without the principal it leaves that out.
    if (!turn.connectorTools || !readsCallerConnections(capabilityId)) return invocation;
    const serverPrincipal = await connectorTurn.resolvePrincipal().catch(() => undefined);
    return serverPrincipal ? { ...invocation, serverPrincipal } : invocation;
  };
}

/**
 * The caller facts of a call from an ended run's background work (C11-3): the
 * session's live facts, made no looser than the level the run ended at. The
 * marks are the union the run rule decided at: the run's frozen marks and the
 * chat's marks at the call. The chat counts as set to Full only when the run
 * also ended at Full and no mark holds; a run that did not end at Full, or a
 * call carrying a mark, holds the call as a ceiling would; and the mode a spin-off would start at is clamped to that level. A
 * chat lowered since is already stricter, and stays so: nothing here widens.
 *
 * @param facts - The session's per-call facts.
 * @param frozen - The level and marks the run ended at.
 */
export function factsAtFrozenLevel(
  facts: InSessionCallFacts,
  frozen: FrozenTurnLevel
): InSessionCallFacts {
  const { level, marks } = frozen;
  const endedAtFull = level.asks === 'never' && level.reach === 'everything';
  const marked = marks.outsider === true || marks.teammate !== undefined;
  const declared = CLAUDE_CODE_CAPABILITIES.permissionModes;
  return async (capabilityId, signal) => {
    const live = await facts(capabilityId, signal);
    const turn = live?.sessionTurnFacts;
    if (!live || !turn) return live;
    const runningMode =
      turn.runningMode !== undefined
        ? clampModeToCeiling(declared, turn.runningMode, level)
        : undefined;
    return {
      ...live,
      sessionTurnFacts: Object.freeze({
        ...turn,
        // A mark (frozen, or the chat's since the run ended) never counts as Full.
        chosenFull: turn.chosenFull && endedAtFull && !marked,
        ceilinged: turn.ceilinged || !endedAtFull || marked,
        ...(runningMode !== undefined ? { runningMode } : {}),
      }),
    };
  };
}

/**
 * The in-session hold for a live session (DOR-939): only with BOTH a session
 * (an event queue to render the inline card into) and the approval primitive
 * can a fresh destructive call hold inline and resume. An unattended turn keeps
 * the seam but never holds: `unattended` is read per call, because one warm
 * session serves turns of both kinds (spec `agent-permissions` D6).
 *
 * @param session - The live session, when the server has one.
 * @param approvals - The approval primitive, when one is wired.
 */
export function inSessionHold(
  session: InSessionToolSession | undefined,
  approvals: AgentToolDeps['approvals']
): InSessionCapabilityHold | undefined {
  if (!session || !approvals) return undefined;
  return { session, approvals, unattended: () => session.unattendedApprovals === true };
}

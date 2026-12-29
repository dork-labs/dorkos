/**
 * What the core tools reach in other domains, handed in through
 * `AgentToolDeps.coreReach` rather than imported (spec
 * `computer-side-starts-alone` §5.1, C9b), as the tasks tools' reach is.
 *
 * Imported, these would have added pairs to the services import boundary
 * and raised another; handed in, `core/operator/agent-tools/` imports no other
 * domain by value. Boot fills it (`startup/agent-tool-reach/core-tool-reach.ts`),
 * and a tool that needs it with nothing wired refuses: unwired is a refusal,
 * never a call that answers from nothing.
 *
 * Types only: every field is the helper's own signature.
 *
 * @module services/core/operator/agent-tools/core-tool-reach
 */
import type { AgentToolDeps } from '../../agent-tool-kit/agent-tool-kit.js';
import type { resolveAgentHome } from '../../agent-identity/agent-home.js';
import type { countBackgroundWorkIn } from '../../../session/running-chats/background-work.js';
import type {
  anotherAgentAsks,
  withoutPrivateToTheAgent,
} from '../../../mesh/doors/agent-current-capability.js';
import type { forReader } from '../../../mesh/doors/mesh-read-capabilities.js';
import type { probeAccount } from '../../../runtimes/claude-code/accounts/account-probe.js';
import type { getAccountUsageStore } from '../../usage/current-usage-store.js';
import type { recordMarkRefused, turnReadOutsideWords } from '../../turn-power/outsider-turn.js';
import type { markedTurnRunsAtFull } from '../../turn-power/full-autonomy.js';
import type { createAgentWorkspace } from '../../agent-creator.js';
import type {
  SessionStartHandler,
  SessionStartCallerResolver,
} from '../../../conversations/chat-messages/spin-off/session-tools.js';
import type { UsageBreakdownReach } from './usage-breakdown-tool.js';

/** The helpers the core tools call in other domains. */
export interface CoreToolReach {
  /** The agent home a folder resolves to (`core/agent-identity`). */
  resolveAgentHome: typeof resolveAgentHome;
  /**
   * How many chats in a folder still have background work running. Async: the
   * module behind it reaches the runtime registry, so boot loads it on first call.
   */
  countBackgroundWorkIn: (folder: string) => Promise<ReturnType<typeof countBackgroundWorkIn>>;
  /** Whether an agent other than the one at a home is asking, as `agent.current` decides it. */
  anotherAgentAsks: typeof anotherAgentAsks;
  /** An agent's file as another agent reads it, with the fields `agent.current` leaves out. */
  withoutPrivateToTheAgent: typeof withoutPrivateToTheAgent;
  /**
   * What a caller may read of each registered agent, as the registry's reads
   * decide it: the `mesh_*` tools filter by the same rule (DOR-5300).
   */
  forReader: typeof forReader;
  /** Read one idle Claude account's usage without a turn (Claude's own probe, C9b). */
  probeAccount: typeof probeAccount;
  /** The words of a probe refusal (an unknown account, or one with no plan usage), or `undefined`. */
  accountProbeRefusal: (err: unknown) => string | undefined;
  /** The account usage store, once boot has made it. */
  accountUsageStore: typeof getAccountUsageStore;
  /**
   * What `accounts_usage_breakdown` reads in other domains (DOR-3590); without it
   * that tool refuses as unwired.
   */
  usageBreakdown?: UsageBreakdownReach;
  /** Whether the calling turn read words from outside the team. */
  turnReadOutsideWords: typeof turnReadOutsideWords;
  /** Record an action the calling turn's mark refused (spec `fewer-asks` §5.3); none in a test. */
  recordMarkRefused?: typeof recordMarkRefused;
  /** Whether a marked turn runs anyway because its chat is set to Full, writing its Activity line. */
  markedTurnRunsAtFull: typeof markedTurnRunsAtFull;
  /** Create an agent's workspace and register it. */
  createAgentWorkspace: (
    ...args: Parameters<typeof createAgentWorkspace>
  ) => ReturnType<typeof createAgentWorkspace>;
  /** A creation refusal's words and code, or `undefined` when `err` is not one. */
  agentCreationRefusal: (err: unknown) => { message: string; code: string } | undefined;
  /**
   * Start a spin-off chat for the caller the capability resolved (`session_start`, C9b): the
   * same handler, with the same checks in the same order, the work queue starts its chats with.
   */
  startSpinOff: (
    deps: AgentToolDeps,
    args: Parameters<SessionStartHandler>[0],
    resolveCaller: SessionStartCallerResolver
  ) => ReturnType<SessionStartHandler>;
  /**
   * Why a start by an agent with no chat asks for a level above its own, or `null`. Asked before
   * the permission gate; `startSpinOff` asks the same rule again. None in a test.
   */
  chatlessStartRefusal?: (
    deps: AgentToolDeps,
    args: Parameters<SessionStartHandler>[0],
    agentPath: string
  ) => Promise<{ error: string; code: string } | null>;
  /**
   * The mode a chat started from an API key's work will run at, for the card that asks about it;
   * `undefined` for any other start. None in a test.
   */
  limitedStartMode?: (
    deps: AgentToolDeps,
    args: Parameters<SessionStartHandler>[0],
    caller: NonNullable<ReturnType<SessionStartCallerResolver>>
  ) => Promise<string | undefined>;
}

/**
 * The reach the core tools were handed.
 *
 * @param deps - The tool dependencies.
 * @throws When nothing is wired, so the tool answers with a refusal.
 */
export function coreReachOf(deps: Pick<AgentToolDeps, 'coreReach'>): CoreToolReach {
  if (!deps.coreReach) throw new Error('The core tools have nothing wired to reach.');
  return deps.coreReach;
}

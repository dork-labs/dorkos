/**
 * In work a limited key started, a card Claude Code might not show to a person
 * (`cardMayNotReachPerson`) is put up by DorkOS's own hook, which waits for the answer. The card is the
 * one `canUseTool` raises, and a deny rule or another hook's refusal still beats a yes.
 *
 * @module services/runtimes/claude-code/tool-gate/key-level/own-card
 */
import type { CanUseTool, HookCallback, HookCallbackMatcher } from '@anthropic-ai/claude-agent-sdk';
import { PENDING_APPROVAL_TIMING } from '../../../shared/timing/pending-approval-timing.js';
import { ControlRequestTimeoutError, requestWithinBound } from '../../sessions/bounded-control.js';
import { keyLimitsTurn } from '../../turn-permission.js';
import { cardMayNotReachPerson, type LiveRules } from './rules-in-force.js';

/**
 * How long deciding whether to ask may take, in every chat. Past it the call is refused.
 *
 * @internal Exported for testing.
 */
export const DECIDE_LIMIT_MS = 60_000;

/** What the model is told when that limit runs out. */
const DECIDE_LIMIT_DENIAL = 'DorkOS couldn’t check this call in time, so it didn’t run. Try again.';

/** The matcher's own limit: a card ends itself first, with an hour to spare. */
const CARD_WAIT_S = Math.ceil(PENDING_APPROVAL_TIMING.attended.expiresAfterMs / 1_000) + 3_600;

/** A hook's answer when it puts the call to a person, with its reason. */
function putToPerson(answer: Awaited<ReturnType<HookCallback>>): { reason?: string } | undefined {
  const said = 'hookSpecificOutput' in answer ? answer.hookSpecificOutput : undefined;
  if (said?.hookEventName !== 'PreToolUse' || said.permissionDecision !== 'ask') return undefined;
  return { reason: said.permissionDecisionReason };
}

/** The answer that refuses a call. */
function refuse(reason: string | undefined): Awaited<ReturnType<HookCallback>> {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      ...(reason ? { permissionDecisionReason: reason } : {}),
    },
  };
}

/**
 * The matcher whose `ask` always reaches a person in work a limited key started. Only that card may
 * wait long: the matcher's time limit covers every chat, so deciding has its own.
 *
 * @param session - The chat's live session, read when the call is made.
 * @param matcher - The matcher that decides whether to ask.
 * @param canUseTool - The launch's own card.
 */
export function withOwnCard(
  session: LiveRules & Parameters<typeof keyLimitsTurn>[0],
  matcher: HookCallbackMatcher,
  canUseTool: CanUseTool
): HookCallbackMatcher {
  const raise =
    (decide: HookCallback): HookCallback =>
    async (hookInput, toolUseId, options) => {
      let answer: Awaited<ReturnType<HookCallback>>;
      try {
        answer = await requestWithinBound(
          () => decide(hookInput, toolUseId, options),
          DECIDE_LIMIT_MS,
          'the held-turn check'
        );
      } catch (error) {
        // Anything else that went wrong is left to `onFailure`, which blocks the call.
        if (!(error instanceof ControlRequestTimeoutError)) throw error;
        return refuse(DECIDE_LIMIT_DENIAL);
      }
      const ask = putToPerson(answer);
      if (hookInput.hook_event_name !== 'PreToolUse' || ask === undefined) return answer;
      const { tool_name: toolName, agent_id: agentID, mcp_server: mcpServer } = hookInput;
      const byHelper = agentID !== undefined;
      if (!keyLimitsTurn(session)) return answer;
      if (!(await cardMayNotReachPerson(session, { toolName, byHelper }))) return answer;
      const input = (hookInput.tool_input ?? {}) as Record<string, unknown>;
      const said = await canUseTool(toolName, input, {
        signal: options.signal,
        toolUseID: hookInput.tool_use_id,
        requestId: hookInput.tool_use_id,
        ...(ask.reason !== undefined ? { decisionReason: ask.reason } : {}),
        ...(agentID !== undefined ? { agentID } : {}),
        ...(mcpServer !== undefined ? { mcpServer } : {}),
      });
      if (said?.behavior !== 'allow') return refuse(said?.message);
      return {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse' as const,
          permissionDecision: 'allow' as const,
          ...(said.updatedInput ? { updatedInput: said.updatedInput } : {}),
        },
      };
    };
  return { ...matcher, hooks: matcher.hooks.map(raise), timeout: CARD_WAIT_S };
}

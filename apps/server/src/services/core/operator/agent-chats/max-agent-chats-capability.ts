/**
 * `runtimes.set_max_agent_chats` (DOR-3441 follow-up): an agent changes how
 * many agent chats run at once on this computer, by its access level. The
 * rules are Security's and live in `./max-agent-chats.ts`; this file is the
 * action that applies them:
 *
 * - in Settings, and Ask by default: the `standing-grant` consent makes an
 *   area-level Allowed ask, so only Allowed on this action raises alone;
 * - a lower is `narrow`, so it never asks;
 * - before any card: over 64, a reason that is not one plain line, a raise
 *   from a turn that read words DorkOS can't vouch for (at any level, Allowed
 *   included), and a raise with no reason or whose `before` is not the value in
 *   force now. `before` is part of the input, so a person's yes covers it, and a
 *   yes stops applying once the setting moved;
 * - the handler asks the same rules again, and refuses a raise the gate let
 *   through as a lower because the setting moved in between.
 *
 * @module services/core/operator/agent-chats/max-agent-chats-capability
 */
import { z } from 'zod';
import { hasHiddenCardCharacters, quoteSummaryValue } from '@dorkos/shared/approval-text';
import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDomain,
} from '../../capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../capabilities/registry.js';
import { registerPreGateRefusal } from '../../capabilities/pre-gate-refusals.js';
import { applyMaxAgentChatsActionWrite, currentMaxAgentChats } from '../config-write.js';
import { recordMarkRefused, turnReadOutsideWords } from '../outside-words/outside-words-turn.js';
import {
  MARKED_RAISE_REFUSAL,
  REASON_NOT_ONE_LINE,
  MAX_AGENT_CHATS_CEILING,
  MAX_AGENT_CHATS_REASON_MAX,
  MAX_AGENT_CHATS_REFUSAL_CODE,
  RAISE_NEEDS_REASON,
  SET_MAX_AGENT_CHATS_ACTION,
  SET_MAX_AGENT_CHATS_TOOL,
  agentChatsRunningNow,
  maxAgentChatsProblem,
  raiseNeedsBefore,
  raisesMaxAgentChats,
  type MaxAgentChatsAllowedBy,
  type MaxAgentChatsDecision,
  type MaxAgentChatsTurn,
} from './max-agent-chats.js';

/** The call's arguments. */
interface SetMaxAgentChatsArgs {
  value: number;
  before?: number;
  reason?: string;
}

/** The parts of a call the rules read. */
function argsOf(input: unknown): {
  value: unknown;
  before: unknown;
  rawReason: string;
  reason: string;
} {
  const args = (input ?? {}) as { value?: unknown; before?: unknown; reason?: unknown };
  const rawReason = typeof args.reason === 'string' ? args.reason : '';
  return { value: args.value, before: args.before, rawReason, reason: rawReason.trim() };
}

/**
 * The sentence a call is refused with before any card, or `null`: over 64, and
 * for a raise, a turn that read outside words or no reason. A lower passes.
 *
 * @param input - The call's arguments.
 * @param turn - The calling turn.
 */
function maxAgentChatsPreGate(input: unknown, turn: MaxAgentChatsTurn): string | null {
  const { value, before, rawReason, reason } = argsOf(input);
  const problem = maxAgentChatsProblem(value);
  if (problem) return problem;
  if (hasHiddenCardCharacters(rawReason)) return REASON_NOT_ONE_LINE;
  const current = currentMaxAgentChats();
  if (!raisesMaxAgentChats(value, current)) return null;
  if (turnReadOutsideWords(turn)) {
    recordMarkRefused(turn, SET_MAX_AGENT_CHATS_ACTION, 'max-agent-chats');
    return MARKED_RAISE_REFUSAL;
  }
  if (reason === '') return RAISE_NEEDS_REASON;
  return before === current ? null : raiseNeedsBefore(current);
}

registerPreGateRefusal(SET_MAX_AGENT_CHATS_ACTION, (input, caller) =>
  maxAgentChatsPreGate(input, caller)
);

/**
 * The calls the gate decided as a raise, so their level was asked. The registry
 * hands the gate and the handler the same parsed input, so a raise the gate let
 * through as a lower (the setting moved in between) is not in here, and is
 * refused rather than run unasked.
 */
const decidedAsRaise = new WeakSet<object>();

/** Which way a call goes for the gate: a lower is `narrow`; a raise follows the level. */
function directionOf(input: unknown): 'narrow' | undefined {
  if (!raisesMaxAgentChats(argsOf(input).value, currentMaxAgentChats())) return 'narrow';
  if (typeof input === 'object' && input !== null) decidedAsRaise.add(input);
  return undefined;
}

/**
 * How this call was allowed, or `null` when a raise has nothing that allows it.
 *
 * @param args - The parsed arguments, the object the gate was asked about.
 * @param context - What the gate concluded.
 */
function allowedByOf(
  args: SetMaxAgentChatsArgs,
  context: CapabilityHandlerContext
): MaxAgentChatsAllowedBy | null {
  if (context.trusted) return 'person';
  if (!raisesMaxAgentChats(args.value, currentMaxAgentChats())) return 'lower';
  if (context.approval?.via === 'approval') return 'ask';
  // Ran with no card: only a raise the gate asked the level about.
  if (context.approval?.via === 'permission' && decidedAsRaise.has(args)) return 'allowed';
  return null;
}

/** Refuse with a sentence, the way every capability answers a refusal. */
function refuse(error: string): never {
  throw new CapabilityToolError({ error, code: MAX_AGENT_CHATS_REFUSAL_CODE });
}

/**
 * The handler: ask the rules again, then write and log the change.
 *
 * @param args - The parsed arguments.
 * @param context - Who the registry verified is calling.
 */
function setMaxAgentChats(args: SetMaxAgentChatsArgs, context: CapabilityHandlerContext) {
  const turn: MaxAgentChatsTurn = {
    ...(context.sessionId ? { sessionId: context.sessionId } : {}),
    ...(context.identity ? { agentPath: context.identity.agentPath } : {}),
  };
  const early = context.trusted
    ? maxAgentChatsProblem(args.value)
    : maxAgentChatsPreGate(args, turn);
  if (early) refuse(early);
  const allowedBy = allowedByOf(args, context);
  if (allowedBy === null) {
    refuse(
      'Agent chats at once changed since you asked, so this now raises it. Nothing changed. ' +
        `Ask again with a reason and before: ${currentMaxAgentChats()}, the value in force now.`
    );
  }
  const before = currentMaxAgentChats();
  const raise = allowedBy === 'allowed' || allowedBy === 'ask';
  const reason = argsOf(args).reason;
  const approval = context.approval?.via === 'approval' ? context.approval : undefined;
  const decided: MaxAgentChatsDecision = {
    allowedBy,
    ...(approval ? { approvalId: approval.approvalId } : {}),
    ...(approval?.decidedByUserId ? { decidedByUserId: approval.decidedByUserId } : {}),
    ...(reason ? { reason } : {}),
    marked: turnReadOutsideWords(turn),
    ...(context.sessionId ? { sessionId: context.sessionId } : {}),
    ...(context.identity ? { actorName: context.identity.displayName } : {}),
    // A raise applies only while the setting still holds the before it named.
    ...(raise && args.before !== undefined ? { expectedBefore: args.before } : {}),
  };
  const result = applyMaxAgentChatsActionWrite(
    args.value,
    decided,
    context.identity
      ? { kind: 'agent', agentName: context.identity.displayName }
      : { kind: 'unattributed' }
  );
  if (!result.ok) {
    refuse(
      result.kind === 'refused' ? result.refusal.message : (result.details?.[0] ?? result.error)
    );
  }
  const running = agentChatsRunningNow();
  return {
    before,
    after: args.value,
    running,
    // Lowering never stops a running chat: they finish, and new ones wait.
    ...(running !== null && running > args.value
      ? { note: `${running} chats are running. They finish; new ones wait for a slot.` }
      : {}),
  };
}

/**
 * The card's view of a call: the before the call names (bound into the
 * approval with the rest of the input), the new value, how many run now when
 * that is known, and the reason.
 */
function cardView(input: unknown): Record<string, unknown> {
  const { value, before, reason } = argsOf(input);
  const running = agentChatsRunningNow();
  return { before, value, ...(running !== null ? { running } : {}), reason };
}

/** Change how many agent chats run at once, on the in-session and external MCP servers. */
export const runtimesMaxAgentChatsDomain: CapabilityDomain = {
  name: 'runtimes',
  capabilities: [
    defineCapability({
      id: SET_MAX_AGENT_CHATS_ACTION,
      title: 'Change how many agent chats run at once',
      description:
        'Set how many agent chats (spin-offs and scheduled runs) run at once on this computer, ' +
        `1 to ${MAX_AGENT_CHATS_CEILING}. Lowering never asks and stops no running chat; new ` +
        'ones wait. Raising follows your access level: it asks a person unless this action is ' +
        'Allowed, and a turn that read words DorkOS can’t vouch for can’t raise it. A raise ' +
        'needs reason, one plain line a person reads, and before, the value in force now.',
      tier: 'act',
      area: 'settings',
      // Ask by default: an area-level Allowed asks, only Allowed on this action raises alone.
      consent: 'standing-grant',
      // A lower never asks; a Settings area a person Blocked still refuses it (fail-safe,
      // pending Security's ruling). A raise follows the level (neither narrow nor widen).
      permissionDirectionForInput: directionOf,
      approvalDisplayFields: ['before', 'value', 'running', 'reason'],
      approvalView: cardView,
      approvalSentence: (input) => {
        const view = cardView(input);
        const running = view.running === undefined ? '' : ` ${String(view.running)} running now.`;
        return (
          `wants to raise agent chats at once from ${String(view.before)} to ` +
          `${String(view.value)}.${running} Reason: ${quoteSummaryValue(String(view.reason))}`
        );
      },
      input: z.object({
        // No `.max()`: over 64 gets its own sentence before any card, not a schema error.
        value: z.number().int().min(1).describe('How many agent chats may run at once'),
        before: z
          .number()
          .int()
          .optional()
          .describe('The value in force now. Required to raise it; ignored when lowering.'),
        reason: z
          .string()
          .max(MAX_AGENT_CHATS_REASON_MAX)
          .optional()
          .describe('Why, in one line. Required to raise it.'),
      }),
      output: z.unknown(),
      surfaces: {
        mcp: {
          toolName: SET_MAX_AGENT_CHATS_TOOL,
          servers: ['in-session', 'external'],
          searchHintFrom: 'description',
          annotations: { idempotentHint: true },
        },
      },
      invoke: async (_deps, input, context) =>
        setMaxAgentChats(input as SetMaxAgentChatsArgs, context),
    }),
  ],
};

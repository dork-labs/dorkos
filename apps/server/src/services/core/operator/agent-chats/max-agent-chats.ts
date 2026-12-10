/**
 * How many agent chats run at once on this computer (`runtimes.maxAgentChats`,
 * DOR-3413), and the one rule every write to it follows (DOR-3441 follow-up,
 * Security's design).
 *
 * The setting used to be a person's alone. It now follows the agent's access
 * level, through its own action, `runtimes.set_max_agent_chats`, in Settings
 * (`max-agent-chats-capability.ts`):
 *
 * 1. **Raising** follows the level. Allowed raises alone; Ask raises after a
 *    person says yes on a card, which the asking agent can never answer. The
 *    action carries the `standing-grant` consent, so only an Allowed set on
 *    this action itself lets an agent raise alone; an area-level Allowed asks.
 * 2. **64 is the most, for everyone**, checked here rather than trusted to the
 *    schema, and refused with a sentence, never clamped.
 * 3. **A turn that read words DorkOS can't vouch for never raises it**, at any
 *    level, Allowed included: refused, not asked (`../outside-words/outside-words-turn.ts`, the
 *    rule `update_agent_config` applies).
 * 4. **Lowering never asks.** Any agent, any turn, down to 1. It applies to
 *    new starts only: running chats finish, and new launches wait. A Settings
 *    area a person Blocked still refuses it (and hides the tool): fail-safe,
 *    pending Security's ruling.
 * 5. **Every change is logged**, raises and lowers alike, as one
 *    `runtimes.max_agent_chats.changed` audit row the Activity feed shows
 *    (`recordMaxAgentChatsChange` in `../config-write.ts`).
 *
 * The general settings doors (`config_patch`, `PATCH /api/config`,
 * `dorkos config set`) follow the same rule through {@link maxAgentChatsDoorRefusal}:
 * they lower for anyone, raise only for a person, and send an agent to the
 * action for a raise.
 *
 * This module holds the rule and imports no other domain.
 *
 * @module services/core/operator/agent-chats/max-agent-chats
 */
import { quoteSummaryValue } from '@dorkos/shared/approval-text';
import type { OutsideWordsTurn } from '../outside-words/outside-words-turn.js';

/** The action an agent changes the setting with. */
export const SET_MAX_AGENT_CHATS_ACTION = 'runtimes.set_max_agent_chats';

/** The action's MCP tool name, as refusals name it. */
export const SET_MAX_AGENT_CHATS_TOOL = 'set_max_agent_chats';

/** The setting, as a dot path. */
export const MAX_AGENT_CHATS_PATH = 'runtimes.maxAgentChats';

/** The most agent chats that may run at once, for a person and an agent alike. */
export const MAX_AGENT_CHATS_CEILING = 64;

/** The longest reason an agent may give. */
export const MAX_AGENT_CHATS_REASON_MAX = 200;

/** The audit action every change records. */
export const MAX_AGENT_CHATS_AUDIT_ACTION = 'runtimes.max_agent_chats.changed';

/** What a raise from a turn that read outside words is refused with. */
export const MARKED_RAISE_REFUSAL =
  "This turn read words DorkOS can't vouch for, such as those from a sign-in on your network, so it " +
  "can't raise how many agent chats run at once. Ask the person to make the change. Lowering it " +
  'still works.';

/** What a yes is refused with once the setting moved after the card was shown. */
export const MOVED_SINCE_ASKED =
  'Agent chats at once changed since the card was shown, so this yes no longer fits. ' +
  'Nothing changed. Ask again with the value in force now as before.';

/** What a raise that does not name the value in force now is refused with. */
export function raiseNeedsBefore(current: number): string {
  return `To raise it, send before: ${current}, the value in force now, so the card shows what changes.`;
}

/** What a reason that is not one plain line is refused with. */
export const REASON_NOT_ONE_LINE =
  'Write reason as one plain line: no line breaks, control characters or hidden characters.';

/**
 * Whether a reason holds a line break, a control character or an invisible
 * formatting character: the same test as `hasHiddenCardCharacters`
 * (`harness/hook-card.ts`), which `update_agent_config` refuses with. Written
 * here rather than imported so this module reaches no other domain.
 *
 * @param reason - The raw reason, before trimming.
 */
export function reasonHasHiddenCharacters(reason: string): boolean {
  return /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(reason);
}

/** What a raise without a reason is refused with. */
export const RAISE_NEEDS_REASON =
  'Say why in reason, in one line: a person reads it in Activity, and on the card when one is asked.';

/** What an agent's raise through a general settings door is refused with. */
const RAISE_THROUGH_ACTION =
  `DorkOS changed nothing. An agent raises ${MAX_AGENT_CHATS_PATH} only with the tool whose ` +
  `name ends in \`${SET_MAX_AGENT_CHATS_TOOL}\`: it follows your access level and asks a person ` +
  'when your level says to. Lowering it works here.';

/** The code a refusal under these rules carries. */
export const MAX_AGENT_CHATS_REFUSAL_CODE = 'MAX_AGENT_CHATS';

/**
 * Why a value can't be the setting, or `null` when it can. Over 64 is refused,
 * never clamped.
 *
 * @param value - The value asked for.
 */
export function maxAgentChatsProblem(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    return 'Agent chats at once is a whole number from 1 to 64. Nothing changed.';
  }
  if (value > MAX_AGENT_CHATS_CEILING) {
    return (
      `${value} is over the most DorkOS allows: ${MAX_AGENT_CHATS_CEILING} agent chats at once. ` +
      'Nothing changed.'
    );
  }
  return null;
}

/**
 * Whether `value` raises the setting above `current`.
 *
 * @param value - The value asked for.
 * @param current - The setting in force now.
 */
export function raisesMaxAgentChats(value: unknown, current: number): boolean {
  return typeof value === 'number' && value > current;
}

/** The value a settings patch writes to this setting, nested or dotted, if it names it. */
export function maxAgentChatsInPatch(patch: unknown): { value: unknown } | undefined {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return undefined;
  const record = patch as Record<string, unknown>;
  if (Object.hasOwn(record, MAX_AGENT_CHATS_PATH)) return { value: record[MAX_AGENT_CHATS_PATH] };
  const runtimes = record.runtimes;
  if (runtimes === null || typeof runtimes !== 'object' || Array.isArray(runtimes)) {
    return undefined;
  }
  return Object.hasOwn(runtimes, 'maxAgentChats')
    ? { value: (runtimes as Record<string, unknown>).maxAgentChats }
    : undefined;
}

/** The calling turn, as the marked-turn rule reads it. */
export type MaxAgentChatsTurn = OutsideWordsTurn;

/**
 * How a change was allowed:
 *
 * - `allowed` — the agent's level is Allowed on this action.
 * - `ask` — a person said yes on the card.
 * - `lower` — it only lowered the setting, which needs nothing.
 * - `person` — a person changed it themselves (Settings, the terminal).
 */
export type MaxAgentChatsAllowedBy = 'allowed' | 'ask' | 'lower' | 'person';

/** How a change was allowed and by whom, for the log: everything but the values. */
export interface MaxAgentChatsDecision {
  /** How it was allowed. */
  allowedBy: MaxAgentChatsAllowedBy;
  /** The card a person answered, for `ask`. */
  approvalId?: string;
  /** The signed-in account that said yes, for `ask`; absent with login off. */
  decidedByUserId?: string;
  /** The agent's one-line reason. */
  reason?: string;
  /** Whether the calling turn read words DorkOS can't vouch for. */
  marked: boolean;
  /** The chat it was changed from, when one. */
  sessionId?: string;
  /** What to call whoever changed it, in the Activity line, when known. */
  actorName?: string;
  /**
   * For the action's write only: the value the card showed as before. The write
   * is refused when the setting no longer holds it. Not logged.
   */
  expectedBefore?: number;
}

/** One change, as it is logged. */
export interface MaxAgentChatsChange extends MaxAgentChatsDecision {
  /** The setting before. */
  before: number;
  /** The setting after. */
  after: number;
}

/**
 * The Activity line: who, which way, from and to, and why.
 *
 * @param change - The change.
 */
export function maxAgentChatsSummary(change: MaxAgentChatsChange): string {
  const verb = change.after > change.before ? 'raised' : 'lowered';
  const tail = `agent chats at once from ${change.before} to ${change.after}`;
  const line = change.actorName
    ? `${change.actorName} ${verb} ${tail}`
    : `${verb === 'raised' ? 'Raised' : 'Lowered'} ${tail}`;
  return change.reason ? `${line}: ${quoteSummaryValue(change.reason)}` : line;
}

let runningReader: (() => number) | undefined;

/**
 * Wire how many agent chats hold a slot now (`launch-cap.ts`). Called once at
 * boot, so this module reaches no other domain; `undefined` unwires (tests).
 *
 * @param reader - The live count.
 */
export function onAgentChatsRunning(reader: (() => number) | undefined): void {
  runningReader = reader;
}

/** How many agent chats run now, or `null` before boot wires the count. */
export function agentChatsRunningNow(): number | null {
  return runningReader ? runningReader() : null;
}

/**
 * The refusal a general settings door answers a write to this setting with, or
 * `undefined` to let it through: over 64 is refused for everyone, a lower is
 * open to anyone, and a raise needs `mayRaise` (a person).
 *
 * @param patch - The raw patch.
 * @param current - The setting in force now.
 * @param mayRaise - Whether this door's caller may raise it.
 */
export function maxAgentChatsDoorRefusal(
  patch: unknown,
  current: number,
  mayRaise: () => boolean
): { status: number; message: string } | undefined {
  const named = maxAgentChatsInPatch(patch);
  if (!named) return undefined;
  const problem = maxAgentChatsProblem(named.value);
  if (problem) return { status: 400, message: problem };
  if (raisesMaxAgentChats(named.value, current) && !mayRaise()) {
    return { status: 403, message: RAISE_THROUGH_ACTION };
  }
  return undefined;
}

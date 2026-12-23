/**
 * Starting a spin-off unmarked, by a person's yes (spec `fewer-asks` item 12, Security's Musts).
 *
 * A `session_start` from a chat whose turn read outside text hands the launcher's mark to the new
 * chat. When the only thing that marks it is that carried mark, the launch raises ONE card first:
 * the brief and the background in full, and the places the launcher's words came from (keys and
 * hosts, never what was read). A person's yes, answered through the approvals route's person bars
 * and nowhere else, clears the carried mark for the new chat: it starts unmarked, having read only
 * what the person saw. Its later reads of files the launcher changed still carry the launcher's
 * sources (`core/turn-power/chat-outside-words.ts`, `clearedReadOwed`).
 *
 * - **Never a refusal.** A no, no answer within the hold (`CAPABILITY_APPROVAL_HOLD_CAP_MS`), a
 *   card taken back, or anything unknown starts the chat marked, exactly as before.
 * - **No card** when anything else holds the launch: a stranger's bound ceiling, a call the
 *   registry's gate already carded (or one it cannot say it did not), a start nobody is there to
 *   answer, no calling chat, or a brief and background that do not fit the card whole. A brief is
 *   never shown cut short.
 * - **Bound to what launches.** The yes is tied to the brief, the background, the folder, the
 *   account, the model, the permission level, the launching chat and the agent. Read again from
 *   the values handed to the launch right before it, a yes that no longer matches is void, and
 *   the chat starts marked.
 *
 * The card is not a capability anyone can invoke: its title and tier come from
 * {@link describeSpinOffClearCapability}, which the approval service's lookup asks at boot.
 *
 * @module services/conversations/chat-messages/spin-off/spin-off-clearing
 */
import {
  APPROVAL_DETAIL_STORED_MAX_LENGTH,
  revealHiddenApprovalText,
} from '@dorkos/shared/approval-schemas';
import { hashApprovalInput, redactSecretsInText } from '@dorkos/shared/approval-text';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { CAPABILITY_APPROVAL_HOLD_CAP_MS } from '@dorkos/shared/constants';
import { ceilingHoldsForOutsider } from '@dorkos/shared/permission-semantics';
import type { ApprovalDecisionOutcome, ApprovalService } from '../../../core/approvals/index.js';
import type { SpinOffClearOutcome } from '../../../core/turn-power/mark-record/mark-outcomes.js';
import type { StartServices } from './start-services.js';
import type { SpinOffCardNote } from '../../../core/turn-power/mark-record/start-kind.js';

/** The card's action id. Not a registered capability: only this module raises it. */
const SPIN_OFF_CLEAR_ID = 'chat.start_spin_off.clear_mark';

/** The card's title, which says what a yes does. */
const CARD_TITLE = 'Start the new chat without the outside-text mark';

/** The card's one line under its title. */
const CARD_SUMMARY = 'Allow, and the new chat starts unmarked, having read only this brief.';

/**
 * The title and tier of this module's card, for the approval service's lookup; `undefined` for
 * any other id.
 *
 * @param capabilityId - The id the approval service is resolving.
 */
export function describeSpinOffClearCapability(
  capabilityId: string
): { title: string; tier: 'act' } | undefined {
  return capabilityId === SPIN_OFF_CLEAR_ID ? { title: CARD_TITLE, tier: 'act' } : undefined;
}

/** The approval service methods the card needs. */
export type SpinOffClearApprovals = Pick<
  ApprovalService,
  'request' | 'awaitDecision' | 'claimVerdictDelivery' | 'consume' | 'retireSuperseded'
>;

/** How an input hash carries the launch it belongs to (`approval-retirement.ts`). */
type FamilyHash = (family: string, inputHash: string) => string;

let approvalsNow: SpinOffClearApprovals | null = null;
let familyHash: FamilyHash | null = null;

/**
 * Hand over the approval primitive once it exists at boot, or `null` to raise no card (then every
 * spin-off starts marked, as before).
 *
 * @param next - The approval service.
 * @param family - How an input hash names its family, so one launch's card can be ended alone.
 */
export function setSpinOffClearApprovals(
  next: SpinOffClearApprovals | null,
  family?: FamilyHash
): void {
  approvalsNow = next;
  familyHash = next && family ? family : null;
}

/** Everything the yes is tied to, read from the values the launch is handed. */
export interface SpinOffBinding {
  /** The chat that starts it. */
  launcher: string;
  /** The agent it runs as. */
  agentPath: string;
  /** The first message, as the starter wrote it. */
  brief: string;
  /** The starter's own background, as it wrote it; empty for none. */
  seed: string;
  /** The folder it runs in. */
  cwd: string;
  /** The account it is started on, or `null` for the usual one. */
  account: string | null;
  /** The model its settings row names, or `null` for none. */
  model: string | null;
  /** The permission level its settings row names. */
  mode: string | null;
}

/** The calling chat, as `session_start` resolved it from server-bound state. */
interface ClearCaller {
  agentPath: string;
  label: string;
  chat: { sessionId: string | null } | null;
  raisedCard?: boolean;
  unattended: boolean;
  signal?: AbortSignal;
}

/** A card raised and answered (or not) for one launch. */
export interface SpinOffClearHeld {
  approvalId: string;
  token: string;
  family: string;
  outcome: ApprovalDecisionOutcome;
}

/** Text a card shows as the agent wrote it, every hidden character made visible, lines kept. */
function shown(text: string): string {
  return text
    .split('\n')
    .map((line) => revealHiddenApprovalText(line))
    .join('\n');
}

/**
 * The card's detail: the brief and background in full, then where the starter's words came from.
 * `undefined` when it would not be stored whole, so no card shows a brief cut short.
 *
 * @param brief - The first message.
 * @param seed - The starter's own background, or empty.
 * @param sources - The starter's sources, as keys and hosts.
 */
function spinOffClearDetail(
  brief: string,
  seed: string,
  sources: readonly string[]
): string | undefined {
  const detail = [
    `First message:\n${shown(brief)}`,
    `Background:\n${seed ? shown(seed) : 'None'}`,
    `The starting chat read words from:\n${sources.join('\n')}`,
  ].join('\n\n');
  return redactSecretsInText(detail).length <= APPROVAL_DETAIL_STORED_MAX_LENGTH
    ? detail
    : undefined;
}

/** The input hash a launch's card is bound to: the launch's own family, then the binding. */
function inputHashOf(family: string, binding: SpinOffBinding): string {
  if (!familyHash) throw new Error('The spin-off card is not wired.');
  return familyHash(family, hashApprovalInput(binding));
}

/**
 * Whether the launch may ask a person to start it unmarked: only its launcher's carried mark marks
 * it, a calling chat stands behind it, somebody can answer, and the registry's gate raised no card.
 */
function mayAsk(
  caller: ClearCaller,
  marked: { permissionCeiling?: TurnPermissionCeiling; carriedMarks?: { outsider: true } }
): boolean {
  if (marked.carriedMarks?.outsider !== true) return false;
  if (marked.permissionCeiling !== undefined && ceilingHoldsForOutsider(marked.permissionCeiling))
    return false;
  return Boolean(caller.chat?.sessionId) && caller.raisedCard === false && !caller.unattended;
}

/**
 * Raise the card for a marked launch and wait for a person, up to the in-session hold. `undefined`
 * when no card may be raised: the launch then starts marked, as before. Never throws.
 *
 * @param services - Where the launcher's words came from.
 * @param start - The caller, the bound its launch carries, the new chat's id and the binding.
 * @param start.caller - The calling chat, from server-bound state.
 * @param start.marked - The bound the launch carries (`outsiderStartCeiling`).
 * @param start.chat - The new chat's id, minted for this launch.
 * @param start.binding - What the yes is tied to, from the launch's values.
 * @param capMs - How long to hold (tests); the in-session hold by default.
 */
export async function askToStartClean(
  services: Pick<StartServices, 'launcherSourceKeys'>,
  start: {
    caller: ClearCaller;
    marked: { permissionCeiling?: TurnPermissionCeiling; carriedMarks?: { outsider: true } };
    chat: string;
    binding: SpinOffBinding;
  },
  capMs = CAPABILITY_APPROVAL_HOLD_CAP_MS
): Promise<SpinOffClearHeld | undefined> {
  const approvals = approvalsNow;
  const launcher = start.caller.chat?.sessionId;
  if (!approvals || !launcher || !mayAsk(start.caller, start.marked)) return undefined;
  try {
    const sources = services.launcherSourceKeys(launcher);
    const detail = spinOffClearDetail(start.binding.brief, start.binding.seed, sources);
    if (detail === undefined) return undefined;
    const family = `spin-off-clear:${start.chat}`;
    const ticket = approvals.request({
      capabilityId: SPIN_OFF_CLEAR_ID,
      inputHash: inputHashOf(family, start.binding),
      summary: CARD_SUMMARY,
      detail,
      requestedBy: start.caller.label,
      requestedByPath: start.caller.agentPath,
      area: null,
      raisesPermissions: true,
      requestingSession: { sessionId: launcher },
    });
    // This hold tells the agent how the card ended, through the tool's own answer: the
    // out-of-band deliverer must never wake the launcher about it as well.
    approvals.claimVerdictDelivery(ticket.approvalId);
    const outcome = await approvals.awaitDecision(ticket.approvalId, {
      timeoutMs: capMs,
      ...(start.caller.signal ? { signal: start.caller.signal } : {}),
    });
    // Nobody answered in the hold: the card ends, so a late yes is never mistaken for one.
    if (outcome === 'timeout') {
      approvals.retireSuperseded({ capabilityId: SPIN_OFF_CLEAR_ID, inputHash: family }, family);
    }
    return { approvalId: ticket.approvalId, token: ticket.token, family, outcome };
  } catch {
    return undefined;
  }
}

/**
 * Spend a person's yes on the launch, right before hand-over, against the binding read again from
 * the launch's own values: what the launch came to. A yes for anything else is void. Never throws.
 *
 * @param held - The card {@link askToStartClean} raised, if any.
 * @param launched - The binding, read from the values handed to the launch.
 */
export function spendStartClean(
  held: SpinOffClearHeld | undefined,
  launched: SpinOffBinding | undefined
): SpinOffClearOutcome | undefined {
  if (!held) return undefined;
  if (held.outcome === 'denied') return 'denied';
  if (held.outcome !== 'granted') return 'no-answer';
  const approvals = approvalsNow;
  if (!approvals || !launched) return 'voided';
  try {
    const spent = approvals.consume(held.token, {
      capabilityId: SPIN_OFF_CLEAR_ID,
      inputHash: inputHashOf(held.family, launched),
    });
    return spent.outcome === 'granted' ? 'cleared' : 'voided';
  } catch {
    return 'voided';
  }
}

/**
 * The bound a launch hands its first turn: what its launcher's turn carries, less the carried mark
 * when a person's yes cleared it. Only the carried mark clears: a bound ceiling rides on.
 *
 * @param marked - The bound the launch carries (`outsiderStartCeiling`).
 * @param cleared - Whether a person's yes was spent on the launch.
 */
export function launchBoundOf(
  marked: { permissionCeiling?: TurnPermissionCeiling; carriedMarks?: { outsider: true } },
  cleared: boolean
): { permissionCeiling?: TurnPermissionCeiling; carriedMarks?: { outsider: true } } {
  if (!cleared) return marked;
  return marked.permissionCeiling ? { permissionCeiling: marked.permissionCeiling } : {};
}

/** A launch's card, as its start row reads it, until the launch says what the card came to. */
export interface SpinOffCard extends SpinOffCardNote {
  /** Say what the card came to, once the yes is spent or not, before the start is noted. */
  settle(outcome: SpinOffClearOutcome): void;
}

/**
 * The note a launch's start row reads, for a launch a card was raised for: whether it starts
 * cleared, and, once, the card's audit row linking the start's own row. Until it is settled it
 * reads as the card's answer with no yes spent (a yes never spent on a launch is void). A launch
 * that never starts writes that row with no link ({@link SpinOffCardNote.onStartRow} with none).
 *
 * @param services - Where the card's row is written.
 * @param held - The card.
 * @param chat - The new chat, and its agent.
 * @param chat.sessionId - The new chat's id.
 * @param chat.agentPath - Its agent.
 */
export function spinOffCard(
  services: Pick<StartServices, 'recordSpinOffClear'>,
  held: SpinOffClearHeld,
  chat: { sessionId: string; agentPath: string }
): SpinOffCard {
  let outcome: SpinOffClearOutcome =
    held.outcome === 'denied' ? 'denied' : held.outcome === 'granted' ? 'voided' : 'no-answer';
  let written = false;
  return {
    get cleared() {
      return outcome === 'cleared';
    },
    settle: (next) => {
      outcome = next;
    },
    onStartRow: (rowId) => {
      if (written) return;
      written = true;
      services.recordSpinOffClear(chat, held.approvalId, outcome, rowId);
    },
  };
}

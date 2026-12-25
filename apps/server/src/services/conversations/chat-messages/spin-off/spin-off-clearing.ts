/**
 * Starting a spin-off without its launcher's mark, by a person's yes (spec `fewer-asks` item 12,
 * Security's Musts).
 *
 * A `session_start` from a chat whose turn read outside text hands the launcher's mark to the new
 * chat. When the only thing that marks it is that carried mark, the launch raises ONE card first:
 * the first message and the whole background the new chat is given (DorkOS's own briefing
 * included), and where the launcher's words came from (names and hosts, never what was read). A
 * person's yes, answered through the approvals route's person bars and nowhere else, clears the
 * carried mark for the new chat. Its later reads of files the launcher changed, and the files a
 * runtime loads on its own, still carry the launcher's sources
 * (`core/turn-power/chat-outside-words.ts`, `clearedReadOwed`).
 *
 * - **Never a refusal for the answer.** A no, no answer within the hold
 *   (`CAPABILITY_APPROVAL_HOLD_CAP_MS`), a card taken back, or anything unknown starts the chat
 *   marked, exactly as before. Only a stop of the calling turn during the hold ends the launch.
 * - **No card** when anything else holds the launch: a stranger's bound ceiling, a call the
 *   registry's gate already carded (or one it cannot say it did not), a start nobody is there to
 *   answer, no calling chat, or a first message and background that do not fit the card whole.
 *   Neither is ever shown cut short.
 * - **Bound to what launches.** The yes is tied to the first message, the background, the folder,
 *   the account, the model, the permission level, the launching chat and the agent. Read again from
 *   the values handed to the launch right before it, a yes that no longer matches is void, and so
 *   is one whose runtime instruction files changed since the launcher took outside words.
 * - **On the record before the yes is spent.** The new chat's row says `cleared` first
 *   (`core/runtime-seam/spin-off-start.ts`), so a restart while it waits for its first turn still
 *   finds it cleared; a row that cannot be written voids the yes. The card's one audit row is
 *   written as the yes is spent (or the launch ends without a start): the record a person reads.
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
import type { ReadMarkSource } from '@dorkos/shared/computer-records';
import { CAPABILITY_APPROVAL_HOLD_CAP_MS } from '@dorkos/shared/constants';
import { ceilingHoldsForOutsider } from '@dorkos/shared/permission-semantics';
import type { ApprovalDecisionOutcome, ApprovalService } from '../../../core/approvals/index.js';
import type { SpinOffClearOutcome } from '../../../core/turn-power/mark-record/mark-outcomes.js';
import type { SpinOffCardNote } from '../../../core/turn-power/mark-record/start-kind.js';
import type { StartServices } from './start-services.js';

/** The card's action id. Not a registered capability: only this module raises it. */
const SPIN_OFF_CLEAR_ID = 'chat.start_spin_off.clear_mark';

/** The card's title when no agent is named; each card names its agent instead. */
const CARD_TITLE = 'An agent wants to start a new chat';

/** The card's one line under its title: what a yes does. */
const CARD_SUMMARY =
  'Allow, and it starts without the limits that words from outside your team set.';

/**
 * The title and tier of this module's card, for the approval service's lookup; `undefined` for
 * any other id. Each card names the agent that asks (`titledPerRequest`).
 *
 * @param capabilityId - The id the approval service is resolving.
 */
export function describeSpinOffClearCapability(
  capabilityId: string
): { title: string; tier: 'act'; titledPerRequest: true } | undefined {
  return capabilityId === SPIN_OFF_CLEAR_ID
    ? { title: CARD_TITLE, tier: 'act', titledPerRequest: true }
    : undefined;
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

/** The bound a launch carries from its launcher's turn (`outsiderStartCeiling`). */
export type StartBound = {
  permissionCeiling?: TurnPermissionCeiling;
  carriedMarks?: { outsider: true };
};

/** Everything the yes is tied to, read from the values the launch is handed. */
export interface SpinOffBinding {
  /** The chat that starts it. */
  launcher: string;
  /** The agent it runs as. */
  agentPath: string;
  /** The first message, as the starter wrote it. */
  brief: string;
  /** The whole background the new chat is given, DorkOS's own briefing included; empty for none. */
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

/** How a folder of outside files reads on a card. */
const PLACE_NAMES: Record<string, string> = {
  temp: 'a temp folder',
  'own-folder-in-temp': 'a folder inside a temp folder',
  downloads: 'the Downloads folder',
  'room-attachments': 'a room’s attachments',
};

/**
 * Where a chat's words came from, as a person reads it on a card: an app by its name, a page or
 * command by its host, a server by its name, else what kind of place. Never what was read.
 *
 * @param source - One source the chat read.
 */
export function sourceName(source: ReadMarkSource): string {
  const titled = (name: string) => `${name[0]!.toUpperCase()}${name.slice(1)}`;
  switch (source.kind) {
    case 'connector':
      return source.toolkit ? titled(source.toolkit) : 'a connected app';
    case 'web':
    case 'shell-network':
      return source.host ?? 'the web';
    case 'mcp':
      return source.server ? `the ${source.server} server` : 'another server';
    case 'file-place':
      return (source.place && PLACE_NAMES[source.place]) ?? 'a folder of outside files';
    case 'room':
      return 'a room';
    case 'chat':
      return 'another chat';
    case 'memory':
      return 'a memory note';
    case 'dorkos-tool':
      return 'a DorkOS tool';
    default:
      return 'a source DorkOS couldn’t name';
  }
}

/** Text a card shows as the agent wrote it, every hidden character made visible, lines kept. */
function shown(text: string): string {
  return text
    .split('\n')
    .map((line) => revealHiddenApprovalText(line))
    .join('\n');
}

/**
 * The card's detail: the first message and the whole background in full, then where the starting
 * chat's words came from. `undefined` when it would not be stored whole, so no card shows either
 * cut short.
 */
function spinOffClearDetail(
  brief: string,
  seed: string,
  sources: readonly string[]
): string | undefined {
  const detail = [
    `First message:\n${shown(brief)}`,
    `Background it gets:\n${seed ? shown(seed) : 'None'}`,
    `The starting chat read words from:\n${sources.map((name) => `- ${name}`).join('\n')}`,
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
 * Whether the launch may ask a person to start it without its launcher's mark: only that carried
 * mark marks it, a calling chat stands behind it, somebody can answer, and the registry's gate
 * raised no card.
 */
function mayAsk(caller: ClearCaller, marked: StartBound): boolean {
  if (marked.carriedMarks?.outsider !== true) return false;
  if (marked.permissionCeiling !== undefined && ceilingHoldsForOutsider(marked.permissionCeiling))
    return false;
  return Boolean(caller.chat?.sessionId) && caller.raisedCard === false && !caller.unattended;
}

/**
 * Raise the card for a marked launch and wait for a person, up to the in-session hold. `undefined`
 * when no card may be raised: the launch then starts marked, as before. Never throws; a card that
 * cannot be waited on is ended.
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
  services: Pick<StartServices, 'launcherSourceNames' | 'launcherMarkReason'>,
  start: { caller: ClearCaller; marked: StartBound; chat: string; binding: SpinOffBinding },
  capMs = CAPABILITY_APPROVAL_HOLD_CAP_MS
): Promise<SpinOffClearHeld | undefined> {
  const approvals = approvalsNow;
  const launcher = start.caller.chat?.sessionId;
  if (!approvals || !launcher || !mayAsk(start.caller, start.marked)) return undefined;
  const family = `spin-off-clear:${start.chat}`;
  // Ends this launch's card while it waits: nobody's later yes may look like one.
  const end = () =>
    approvals.retireSuperseded({ capabilityId: SPIN_OFF_CLEAR_ID, inputHash: family }, family);
  let asked = false;
  try {
    const sources = services.launcherSourceNames(launcher);
    const detail = spinOffClearDetail(start.binding.brief, start.binding.seed, sources);
    if (detail === undefined) return undefined;
    const ticket = approvals.request({
      capabilityId: SPIN_OFF_CLEAR_ID,
      inputHash: inputHashOf(family, start.binding),
      title: `${start.caller.label} wants to start a new chat`,
      summary: CARD_SUMMARY,
      detail,
      requestedBy: start.caller.label,
      requestedByPath: start.caller.agentPath,
      area: null,
      raisesPermissions: true,
      markReason: services.launcherMarkReason(launcher),
      requestingSession: { sessionId: launcher },
    });
    asked = true;
    // This hold tells the agent how the card ended, through the tool's own answer: the
    // out-of-band deliverer must never wake the launcher about it as well.
    approvals.claimVerdictDelivery(ticket.approvalId);
    const outcome = await approvals.awaitDecision(ticket.approvalId, {
      timeoutMs: capMs,
      ...(start.caller.signal ? { signal: start.caller.signal } : {}),
    });
    if (outcome === 'timeout') end();
    return { approvalId: ticket.approvalId, token: ticket.token, family, outcome };
  } catch {
    if (asked) {
      try {
        end();
      } catch {
        // The card runs out on its own.
      }
    }
    return undefined;
  }
}

/**
 * Spend a person's yes on the launch, right before hand-over, against the binding read again from
 * the launch's own values: what the launch came to. A yes for anything else is void, and so is one
 * whose runtime instruction files (or DorkOS's own files for the agent) changed since the launcher
 * first took outside words, or when that time is unknown (Security M2). The Claude config folder
 * the launch runs on counts too, and a launch on Claude Code whose folder cannot be told voids it.
 * The new chat's row says `cleared` before the yes is spent, and a row that cannot say so voids it.
 * Never throws.
 *
 * @param services - Whether the launch's instruction files are unchanged, and the chat's row.
 * @param held - The card {@link askToStartClean} raised, if any.
 * @param launched - The binding, read from the values handed to the launch.
 * @param claudeRoot - The launch's Claude config folder (`launchClaudeRoot`): `undefined` for
 *   another runtime, `null` when it cannot be told.
 * @param chat - The new chat, by the id its launch minted.
 */
export function spendStartClean(
  services: Pick<StartServices, 'launchInstructionsClean' | 'recordSpinOffStart'>,
  held: SpinOffClearHeld | undefined,
  launched: SpinOffBinding | undefined,
  claudeRoot: string | null | undefined,
  chat: string
): SpinOffClearOutcome | undefined {
  if (!held) return undefined;
  if (held.outcome === 'denied') return 'denied';
  if (held.outcome !== 'granted') return 'no-answer';
  const approvals = approvalsNow;
  if (!approvals || !launched || claudeRoot === null) return 'voided';
  // Written once, so a yes voided below leaves `cleared`: that only adds checks to a marked chat.
  if (!services.recordSpinOffStart(chat, 'cleared')) return 'voided';
  try {
    const spent = approvals.consume(held.token, {
      capabilityId: SPIN_OFF_CLEAR_ID,
      inputHash: inputHashOf(held.family, launched),
    });
    if (spent.outcome !== 'granted') return 'voided';
    return services.launchInstructionsClean(
      launched.launcher,
      launched.cwd,
      launched.agentPath,
      claudeRoot
    )
      ? 'cleared'
      : 'voided';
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
export function launchBoundOf(marked: StartBound, cleared: boolean): StartBound {
  if (!cleared) return marked;
  return marked.permissionCeiling ? { permissionCeiling: marked.permissionCeiling } : {};
}

/** A launch's card, as its start row reads it, and its one audit row. */
export interface SpinOffCard extends SpinOffCardNote {
  /**
   * Say what the card came to and write its audit row, once: before the hand-over, or
   * `not-started` when the launch ends without one. A launch that fails after the hand-over adds
   * one `not-started` row; any other later call changes nothing.
   */
  settle(outcome: SpinOffClearOutcome): void;
}

/**
 * The card a launch raised, for its start's row (`noteSpinOffLaunch`) and its one audit row.
 * Until it is settled it reads as not cleared.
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
  let settled: SpinOffClearOutcome | undefined;
  return {
    approvalId: held.approvalId,
    get cleared() {
      return settled === 'cleared';
    },
    settle: (outcome) => {
      // A launch refused after its yes was spent says so too: that row is the only second one.
      const after = settled !== undefined && settled !== 'not-started' && outcome === 'not-started';
      if (settled !== undefined && !after) return;
      settled = outcome;
      services.recordSpinOffClear(chat, held.approvalId, outcome);
    },
  };
}

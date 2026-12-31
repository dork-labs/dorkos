/**
 * What the permission gate does with a paid run (DOR-4204 PR 2, spec 1.0
 * §4.1). The connector preflight decides, from the meter, whether a paid run
 * runs quietly, asks, or is refused; this turns that answer into the call's
 * permission, in one place.
 *
 * It only ever makes a call stricter: a Blocked call stays Blocked, a call
 * that would have run unasked asks a person, and a refusal never reaches a
 * card at all.
 *
 * @module services/core/capabilities/spend-permission
 */
import type { KeyWrites } from '../../../lib/program-reach/key-writes.js';
import type { ApprovalSpend } from '@dorkos/shared/approval-schemas';
import type { CapabilityTier } from '@dorkos/shared/capabilities';
import type { EscalatedCapabilityCall } from './declarations/escalation.js';
import { CapabilityToolError } from './mcp-envelope.js';
import type { CallPermission } from './permission-enforcement.js';

/** Why a paid run asks a person. */
export type SpendAskReason = 'no-limit' | 'unknown-price' | 'meter-unreadable';

/**
 * Why a paid run's card was raised, for the words the agent reads (DOR-4447).
 * `only` is true when nothing but the spend limit would have raised it, so
 * setting a limit and a price is what would stop the asking.
 */
export interface SpendAsk {
  reason: SpendAskReason;
  only: boolean;
}

/** What the connector preflight tells the gate about one paid run. */
export type SpendPreflight =
  | { kind: 'run' }
  | { kind: 'ask'; reason: SpendAskReason; card: ApprovalSpend }
  | {
      kind: 'refuse';
      code: 'SPEND_LIMIT' | 'SPEND_OUTSIDER';
      message: string;
      /** Writes the refusal's Activity line; the gate stops it before the broker would. */
      record?: () => void;
    };

/**
 * Refuse a paid run the preflight refused: past the limit, or on an
 * outsider-marked turn. No card is raised (spec §4.1, Security Must 1), and
 * the refusal's Activity line is written here, once.
 *
 * @param spend - The preflight's answer, if the run is paid.
 * @throws {CapabilityToolError} When the answer is a refusal.
 */
export function refuseSpend(spend: SpendPreflight | undefined): void {
  if (spend?.kind === 'refuse') {
    spend.record?.();
    throw new CapabilityToolError({ error: spend.message, code: spend.code });
  }
}

/**
 * What a paid run's card tells the agent about its cost, or nothing for a run that asks nothing.
 *
 * `only` when nothing but the spend limit would raise the card: a read (Ask lets reads through),
 * or an `act` call its permission does not ask about, and never a turn whose outside words would
 * ask anyway. Only then can a limit stop the asking.
 *
 * @param spend - The preflight's answer, when the paid run must ask.
 * @param resolved - What the permission gate resolved, or `null` when no area governs it.
 * @param tier - The capability's own tier.
 */
export function spendAskOnCard(
  spend: { readonly reason: SpendAskReason } | undefined,
  resolved: CallPermission | null,
  tier: CapabilityTier
): { spendAsk?: SpendAsk } {
  if (!spend) return {};
  const only =
    !resolved?.forOutsideWords &&
    !resolved?.appRowAsks &&
    (tier === 'observe' || (tier === 'act' && resolved?.state !== 'ask'));
  return { spendAsk: { reason: spend.reason, only } };
}

/**
 * The action a call is gated as. A read raises no card by its tier; a paid one that must ask does,
 * and so does one the owner's connected-app rows set to Ask.
 *
 * @param action - The action the call reached.
 * @param permission - The permission it is gated on.
 * @param spendAsks - Whether it is a paid run that must ask.
 */
export function askingAction(
  action: EscalatedCapabilityCall['action'],
  permission: CallPermission | null,
  spendAsks: boolean
): EscalatedCapabilityCall['action'] {
  const asks = spendAsks || permission?.appRowAsks === true;
  return asks && action.tier === 'observe' ? { ...action, tier: 'act' } : action;
}

/**
 * The permission for a paid run that must ask: a card at every level, Full
 * and Bypass included, because a limit is the only standing yes for money.
 *
 * @param resolved - What the permission gate resolved, or `null` when no area governs it.
 */
function spendPermission(resolved: CallPermission | null): CallPermission {
  if (resolved?.state === 'blocked') return resolved;
  return {
    area: resolved?.area ?? 'connections',
    state: 'ask',
    source: 'always-asks',
    layer: 'floor',
  };
}

/**
 * The permission a call is gated on: a card for a paid run that must ask, and
 * for a program's key whose level asks before this call; otherwise what the
 * permission gate resolved.
 *
 * @param escalated - The permission the gate resolved, and the action it decides.
 * @param call - Whether the call spends past a limit, the key's rule, and the call itself.
 */
export function heldPermission(
  escalated: Pick<EscalatedCapabilityCall, 'permission' | 'action'>,
  call: {
    readonly spendAsks: boolean;
    readonly keyWrites: KeyWrites | undefined;
    readonly id: string;
    readonly input: unknown;
  }
): CallPermission | null {
  const { permission: resolved, action } = escalated;
  if (call.spendAsks) return spendPermission(resolved);
  const asks = call.keyWrites?.asks({ id: call.id, tier: action.tier, input: call.input });
  if (!asks || resolved?.state === 'blocked') return resolved;
  return {
    area: resolved?.area ?? 'agents',
    state: 'ask',
    source: 'always-asks',
    layer: 'floor',
  };
}

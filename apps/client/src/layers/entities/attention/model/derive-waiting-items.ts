/**
 * Every raw item waiting on a person — one entry per approval, per ask, per
 * schedule. Pure, the item-granular sibling of {@link deriveAttentionSignals}.
 *
 * `deriveAttentionSignals` answers "what needs the operator" at SESSION
 * granularity: a burst of three asks from one agent collapses to the oldest
 * one, because the Heads Up zone and the arrival watch behind the knock and
 * the OS banner draw one row per blocked session. The Inbox popover draws one
 * CARD per ask (`AskList` groups a burst visually but still counts and
 * answers each one), so it needs the un-collapsed list — this is that list
 * (spec `schedule-approval-experience` §C4).
 *
 * The two derivations differ in granularity on purpose; they must not differ
 * in VOCABULARY. Both build every id and kind through `signal-ids.ts`'s
 * functions, so a change to how one interaction type is classified reaches
 * both at once — the fix for the drift risk the spec names: "a new kind added
 * to one, filtered from the other."
 *
 * @module entities/attention/model/derive-waiting-items
 */
import type { SecurityUpdateNotice } from '@dorkos/shared/marketplace-schemas';
import type { PendingApproval } from '@dorkos/shared/approval-schemas';
import type { InteractionPendingEvent } from '@dorkos/shared/interaction-events';
import type { Task } from '@dorkos/shared/types';
import type { PendingExtensionApproval } from '@dorkos/shared/extension-approval-schemas';
import type { ExtensionDecisionDTO } from '@dorkos/shared/extension-decision-schemas';
import type { AdapterConfirmation } from '@dorkos/shared/relay-schemas';
import type { AttentionSignalKind } from './attention-signal';
import {
  approvalSignalId,
  extensionApprovalSignalId,
  extensionDecisionSignalId,
  interactionSignalId,
  interactionSignalKind,
  pausedConnectionSignalId,
  scheduleSignalId,
} from './signal-ids';

/** A connection paused until its owner confirms what it sends (DOR-3271). */
export interface PausedConnectionItem {
  /** The connection's id. */
  id: string;
  /** Its name ("Deploy hooks"). */
  name: string;
  /** Its kind ("Webhook"). */
  kind: string;
  /** What it sends, where, and what it dropped. */
  confirmation: AdapterConfirmation;
}

/**
 * One raw item occupying a slot in the waiting queue.
 *
 * Carries only what a count and an agreement check need — no presentation.
 * `id` matches the `AttentionSignal.id` {@link deriveAttentionSignals} would
 * build for the same underlying approval, ask or schedule, so the two lists
 * can be compared directly.
 */
export interface WaitingItem {
  /** Stable across polls — the same namespacing `AttentionSignal.id` uses. */
  id: string;
  /**
   * Always one of the kinds a raw queue item can be. Never `error`: an
   * errored session raises no approval, no ask and no schedule, so it never
   * reaches this derivation at all — membership is enforced by which sources
   * are read, the same way {@link deriveAttentionSignals}'s own doc describes
   * its BC-5 allowlist.
   */
  kind: Exclude<AttentionSignalKind, 'error'>;
}

/** What {@link deriveWaitingItems} reads: the three raw queues, at full per-item granularity. */
export interface WaitingQueueSources {
  /** Capability approvals waiting on a person. */
  approvals: readonly PendingApproval[];
  /** Every prompt anywhere in the fleet that is waiting on a person, uncollapsed. */
  asks: readonly InteractionPendingEvent[];
  /** Schedules an agent proposed and parked. */
  schedules: readonly Task[];
  /** Schedules with two or more consecutive failed or blocked runs. */
  failingSchedules?: readonly Task[];
  /**
   * Installed extensions waiting for a person to turn them on (DOR-2517).
   * Optional so a caller that only reads the three blocking queues — the
   * agreement check against {@link deriveAttentionSignals} — can leave it out.
   */
  extensionApprovals?: readonly PendingExtensionApproval[];
  /**
   * Decisions extensions asked a person about (spec `flow-multiproject`
   * §7.5). Optional for the same reason as {@link extensionApprovals}.
   */
  extensionDecisions?: readonly ExtensionDecisionDTO[];
  /** Connections paused until their owner confirms them. Optional, like the two above. */
  pausedConnections?: readonly PausedConnectionItem[];
  /** The id of the handoff an agent is waiting on a person to answer, if any. */
  browserHandoffId?: string | null;
  /** Security fixes on offer for installed packages (DOR-3069). Optional, like the others. */
  securityUpdates?: readonly SecurityUpdateNotice[];
  /** The one-time "Which of these agents did you make?" question is open. */
  ownerMadeQuestion?: boolean;
  /** How many marked agents moved, so their marks stopped counting. One item, whatever the count. */
  ownerMadeMoved?: number;
}

/**
 * Every raw item waiting on a person, in the order the three sources are read.
 *
 * @param sources - The three raw queues.
 */
export function deriveWaitingItems(sources: WaitingQueueSources): WaitingItem[] {
  const items: WaitingItem[] = [];

  for (const approval of sources.approvals) {
    items.push({ id: approvalSignalId(approval.approvalId), kind: 'permission-prompt' });
  }

  for (const ask of sources.asks) {
    items.push({
      id: interactionSignalId(ask.interaction.id),
      kind: interactionSignalKind(ask.interaction.type),
    });
  }

  for (const task of sources.schedules) {
    items.push({ id: scheduleSignalId(task.id), kind: 'schedule-approval' });
  }

  for (const task of sources.failingSchedules ?? []) {
    items.push({ id: `schedule-failure:${task.id}`, kind: 'schedule-failure' });
  }

  for (const approval of sources.extensionApprovals ?? []) {
    items.push({ id: extensionApprovalSignalId(approval), kind: 'extension-approval' });
  }

  for (const decision of sources.extensionDecisions ?? []) {
    items.push({ id: extensionDecisionSignalId(decision.id), kind: 'extension-decision' });
  }

  for (const paused of sources.pausedConnections ?? []) {
    items.push({
      id: pausedConnectionSignalId(paused.id, paused.confirmation.fingerprint),
      kind: 'connection-confirmation',
    });
  }

  for (const update of sources.securityUpdates ?? []) {
    items.push({
      id: `security-update:${update.installPath ?? update.packageName}:${update.latestVersion}`,
      kind: 'security-update',
    });
  }

  if (sources.ownerMadeQuestion) {
    items.push({ id: 'owner-made-question', kind: 'owner-made-question' });
  }

  // One grouped row in the Inbox, never one per agent.
  if ((sources.ownerMadeMoved ?? 0) > 0) {
    items.push({ id: 'owner-made-moved', kind: 'owner-made-moved' });
  }

  if (sources.browserHandoffId) {
    items.push({ id: `browser-handoff:${sources.browserHandoffId}`, kind: 'browser-handoff' });
  }

  return items;
}

/**
 * Another computer's native asks on Needs you (spec `space-computer-contract`
 * §5.2 "Answers", §5.7; proofs G12 and G16; step W16). Each card the home
 * holds for a native ask (`NativeCards`, W14) is shown as the existing
 * approval card, with the computer named on its "from" line
 * (`requestedViaHostId`, read from the home's own record). A person's answer
 * there goes to that computer as `turn.answer`, once.
 *
 * - **The person's proof is the approval card's own, gated on what the answer
 *   grants** (Security's ruling, `runtime-tool-asks.ts`). A one-time yes or no
 *   grants nothing lasting, so it needs no passkey from away, as a local
 *   runtime tool's one-time answer in the chat; a yes on the network is
 *   refused; the card offers no Always allow (G16). Nothing is sent until the
 *   approval is decided.
 * - **Once.** The decision's token is spent before the answer goes; the
 *   answer then goes through the run's own routing (owner and current send)
 *   and is kept until the computer has it (`wire_pending_answers`). A card
 *   answered first in the chat makes this one's answer refused.
 * - **A one-time yes or no.** The card offers no Always allow (`area: null`).
 * - **Who answered** is the person who decided the approval, a yes or a no,
 *   read in the decision's own request and stamped on the home's own record
 *   of the answer.
 * - **A card that goes** (the computer no longer lists the ask, a new boot,
 *   its time ran out) has its approval ended, so no later yes reaches anything.
 *
 * @module startup/computers/native-card-approvals
 */
import { hashApprovalInput } from '@dorkos/shared/approval-text';
import { CAPABILITY_APPROVAL_HOLD_CAP_MS } from '@dorkos/shared/constants';
import { hostRefOf } from '@dorkos/shared/space-computers';
import type { TurnAnswer } from '@dorkos/shared/turn-answer';
import { logger } from '../../lib/logger.js';
import { familyInputHash } from '../../services/core/approvals/approval-retirement.js';
import type { WholeRequest } from '../../services/core/approvals/request-text/whole-request.js';
import { RUNTIME_TOOL_ASK_ID } from '../../services/core/approvals/model/runtime-tool-asks.js';
import type { ApprovalService } from '../../services/core/approvals/approval-service.js';
import type {
  NativeCard,
  NativeCardKey,
  NativeCards,
} from '../../services/core/hub-relay/native-cards/native-cards.js';
import { eventFanOut } from '../../services/core/event-fan-out.js';
import {
  type AuditActorContext,
  currentAuditActor,
  runWithAuditActor,
} from '../../services/record/audit/audit-context.js';
import { personWhoDecided } from '../../services/record/audit/audit-trail.js';

/** The action id a native ask's card names: an ask, never a capability anyone can invoke. */
const NATIVE_ASK_CAPABILITY_ID = RUNTIME_TOOL_ASK_ID;

/** The card's one line under its title: what a yes does. */
const CARD_SUMMARY = 'Allow it once on that computer, or deny it.';

/** The approval service methods the cards need. */
export type NativeCardApprovalService = Pick<
  ApprovalService,
  'request' | 'awaitDecision' | 'consume' | 'retireSuperseded'
>;

/** What the cards read and answer through. */
export interface NativeCardApprovalDeps {
  /** The approval service, or `null` before it exists: then no card is shown on Needs you. */
  approvals(): NativeCardApprovalService | null;
  /** The home's native cards. */
  readonly cards: Pick<NativeCards, 'cardsOf'>;
  /** Send a person's answer to the run's computer; whether it was taken. */
  answer(runId: string, askId: string, response: TurnAnswer): Promise<boolean>;
  /** How long to wait for a decision; the card's own hold cap by default. */
  readonly holdMs?: number;
}

/**
 * The title and tier of a native ask's card, for the approval service's lookup;
 * `undefined` for any other id. Destructive, the most cautious tier: the ask is
 * whatever the runtime asked to run. Each card names its tool and computer.
 *
 * @param capabilityId - The id the approval service is resolving.
 */
export function describeNativeAskCapability(
  capabilityId: string
): { title: string; tier: 'destructive'; titledPerRequest: true } | undefined {
  return capabilityId === NATIVE_ASK_CAPABILITY_ID
    ? { title: 'Allow a tool on another computer', tier: 'destructive', titledPerRequest: true }
    : undefined;
}

/** One card's family: its own key, so ending it ends only its approval. */
const familyOf = (key: NativeCardKey) =>
  `native-ask:${key.hostId}:${key.bootId}:${key.runId}:${key.askId}`;

/** The whole ask: its input, with the tool and the computer it would run on. */
function wholeRequestOf(card: NativeCard): WholeRequest {
  const besides = [
    { name: 'Tool', value: card.toolName },
    { name: 'Computer', value: card.label },
  ];
  return 'parts' in card.request
    ? {
        arguments: Object.fromEntries(card.request.parts.map((part) => [part.name, part.value])),
        besides,
      }
    : { arguments: {}, needs: { name: 'Input', text: card.request.text }, besides };
}

/** Every native card shown on Needs you, by family. */
export class NativeCardApprovals {
  private readonly shown = new Set<string>();

  /**
   * Show native cards as approval cards.
   *
   * @param deps - The approval service, the native cards and the answer path.
   */
  constructor(private readonly deps: NativeCardApprovalDeps) {}

  /**
   * A status was applied for a computer: show each new card, and end the
   * approval of each card it no longer has.
   *
   * @param hostId - The computer record's ULID.
   */
  reported(hostId: string): void {
    const approvals = this.deps.approvals();
    if (!approvals) return;
    const live = new Set<string>();
    for (const card of this.deps.cards.cardsOf(hostId)) {
      const family = familyOf(card);
      live.add(family);
      if (this.shown.has(family)) continue;
      this.shown.add(family);
      void this.ask(approvals, card, family);
    }
    for (const family of [...this.shown]) {
      if (!family.startsWith(`native-ask:${hostId}:`) || live.has(family)) continue;
      this.shown.delete(family);
      this.end(approvals, family);
    }
  }

  /** Raise one card's approval, wait for a person, and send what they decided. */
  private async ask(
    approvals: NativeCardApprovalService,
    card: NativeCard,
    family: string
  ): Promise<void> {
    const inputHash = familyInputHash(family, hashApprovalInput({ digest: card.digest }));
    try {
      const ticket = approvals.request({
        capabilityId: NATIVE_ASK_CAPABILITY_ID,
        inputHash,
        title: `${card.label} wants to run ${card.toolName}`,
        summary: CARD_SUMMARY,
        ...(card.preview ? { detail: card.preview } : {}),
        wholeRequest: wholeRequestOf(card),
        requestedViaHostId: hostRefOf(card.hostId),
        area: null,
      });
      // Who decided, and from which device: the decision's own request, for a yes and a no alike.
      let decider: AuditActorContext | undefined;
      const unsubscribe = eventFanOut.subscribe((eventName, data) => {
        if (eventName !== 'approval_resolved') return;
        if ((data as { approvalId?: string }).approvalId !== ticket.approvalId) return;
        const scoped = currentAuditActor();
        if (scoped?.actor.kind === 'person') decider = scoped;
      });
      let outcome: Awaited<ReturnType<NativeCardApprovalService['awaitDecision']>>;
      try {
        outcome = await approvals.awaitDecision(ticket.approvalId, {
          timeoutMs: this.deps.holdMs ?? CAPABILITY_APPROVAL_HOLD_CAP_MS,
        });
      } finally {
        unsubscribe();
      }
      if (outcome !== 'granted' && outcome !== 'denied') {
        this.end(approvals, family);
        return;
      }
      // Spent before the answer goes: one decision, one answer.
      const spent = approvals.consume(ticket.token, {
        capabilityId: NATIVE_ASK_CAPABILITY_ID,
        inputHash,
      });
      if (spent.outcome !== 'granted' && spent.outcome !== 'denied') return;
      const response: TurnAnswer = {
        kind: 'tool',
        approved: spent.outcome === 'granted',
        ...(spent.outcome === 'denied' && spent.reason ? { denyReason: spent.reason } : {}),
      };
      const decidedBy = spent.outcome === 'granted' ? spent.decidedByUserId : undefined;
      // Who answered is the person who decided, yes or no, on the home's own record of the answer.
      const scope = decider ?? { actor: personWhoDecided(decidedBy), surface: 'app' as const };
      await runWithAuditActor(scope, () => this.deps.answer(card.runId, card.askId, response));
    } catch (error) {
      logger.warn('[SpaceComputers] a native ask’s card could not be answered', {
        error: (error as Error).name,
      });
    }
  }

  /** End a card's approval: no later yes reaches anything. */
  private end(approvals: NativeCardApprovalService, family: string): void {
    try {
      approvals.retireSuperseded(
        { capabilityId: NATIVE_ASK_CAPABILITY_ID, inputHash: familyInputHash(family, 'gone') },
        family
      );
    } catch (error) {
      logger.warn('[SpaceComputers] a native ask’s card could not be ended', {
        error: (error as Error).name,
      });
    }
  }
}

let installedApprovals: NativeCardApprovalService | null = null;

/**
 * Hand over the approval service once it exists at boot, or `null`: then no
 * native ask is shown on Needs you (it can still be answered in its chat).
 *
 * @param approvals - The approval service.
 */
export function setNativeCardApprovals(approvals: NativeCardApprovalService | null): void {
  installedApprovals = approvals;
}

/** The approval service handed over at boot, or `null`. */
export function nativeCardApprovalService(): NativeCardApprovalService | null {
  return installedApprovals;
}

/**
 * The tray body: every prompt waiting on a person, in one place.
 *
 * @module features/ask/ui/AskList
 */
import { useMemo } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { InteractionPendingEvent } from '@dorkos/shared/interaction-events';
import {
  askerFallbackName,
  useAskReceipts,
  useSettlingAsks,
  type AskReceipt,
} from '@/layers/entities/attention';
import { groupAsks, type AskGroup } from '../lib/group-asks';
import { useAnswerAsk } from '../model/use-answer-ask';
import { AskStack, SettledAskStack, type AskStackItem } from './AskStack';
import { InteractionAsk } from './InteractionAsk';

/**
 * When this prompt runs out, in epoch ms.
 *
 * The budget rides on every kind now, so this is the same anchor the card's own
 * countdown uses. A DTO too old to carry one is measured from its remainder,
 * which is the only reading available for it.
 *
 * @param ask - The prompt to place.
 */
function askDeadline(ask: InteractionPendingEvent): number {
  const { startedAt, timeoutMs, remainingMs } = ask.interaction;
  return timeoutMs === undefined ? startedAt + remainingMs : startedAt + timeoutMs;
}

/** One waiting approval, as the burst card draws it. */
function stackItem({ interaction }: InteractionPendingEvent): AskStackItem[] {
  if (interaction.type !== 'approval') return [];
  const { id, toolName, input, inputComplete, description, decisionReason } = interaction;
  const { blockedPath, requestCode } = interaction;
  return [
    {
      id,
      toolName,
      input,
      inputComplete,
      description,
      decisionReason,
      blockedPath,
      requestCode,
    },
  ];
}

/** How a prompt ended, so only prompts that ended alike share one receipt. */
function endingOf(receipt: AskReceipt | undefined): string {
  if (receipt === undefined) return '';
  const { outcome, decision, byThisWindow, resolvedBy } = receipt;
  return [outcome, decision, byThisWindow, resolvedBy].join('/');
}

/** Never show more cards at once than a person can actually work through. */
const MAX_CARDS = 6;

/** What {@link AskList} takes. */
export interface AskListProps {
  /** Every prompt waiting on a person. */
  asks: readonly InteractionPendingEvent[];
  /** Session id → what to call its agent, when the surface holds the roster. */
  agentNames?: Readonly<Record<string, string>>;
  /** Where "Open session" goes; absent hides the action. */
  onOpenSession?: (sessionId: string) => void;
  /** Rendered when nothing is waiting. Omit for a list that simply draws nothing. */
  emptyState?: React.ReactNode;
  /**
   * Which answered prompts, still saying how they ended, belong in THIS list.
   * For a surface that splits the queue into several lists (the Inbox's
   * project groups, spec `flow-multiproject` §6.3), so a receipt is drawn in
   * its own group once rather than in every one. Omit to draw them all.
   */
  holds?: (ask: InteractionPendingEvent) => boolean;
}

/**
 * The stack of Ask cards, shared by every surface that shows the tray.
 *
 * Sorted by time left, soonest first: the prompt about to auto-deny is the one
 * a person should answer, and a list ordered by arrival buries it. Bursts from
 * one agent collapse into one card ({@link groupAsks}).
 *
 * Long queues are capped rather than endless, but the cap is STATED: a hidden
 * seventh prompt is an agent parked with no way for anyone to know.
 */
export function AskList({ asks, agentNames, onOpenSession, emptyState, holds }: AskListProps) {
  const { answerAll, isAnswering, error } = useAnswerAsk();
  // The answered ones are still drawn for a beat, saying how they ended. They
  // are NOT part of what is waiting — the count belongs to `asks` alone.
  const settling = useSettlingAsks();
  const receipts = useAskReceipts();
  const groups = useMemo((): (AskGroup & { receipt?: AskReceipt })[] => {
    // By DEADLINE, not by the remainder the list happened to be read at:
    // `remainingMs` is a snapshot taken at different instants for prompts that
    // arrived at different times, so sorting on it puts a nearly-expired ask
    // below a fresh one whose envelope is simply newer.
    const soonestFirst = [...asks].sort((a, b) => askDeadline(a) - askDeadline(b));
    const held = settling.filter(
      (ask) =>
        // Only a prompt that can say how it ended is still drawn.
        receipts[ask.interaction.id] !== undefined &&
        !asks.some((waiting) => waiting.interaction.id === ask.interaction.id) &&
        (holds === undefined || holds(ask))
    );
    // Grouped apart from what is waiting, so a burst's count and its answers
    // cover only prompts that can still be answered.
    return [
      ...groupAsks(soonestFirst),
      ...groupAsks(held, (ask) => endingOf(receipts[ask.interaction.id])).map((group) =>
        group.kind === 'stack'
          ? { ...group, receipt: receipts[group.asks[0].interaction.id] }
          : group
      ),
    ];
  }, [asks, settling, holds, receipts]);

  /** The prompts of a burst its card drew, by the ids it hands back. */
  const drawn = (group: Extract<AskGroup, { kind: 'stack' }>, ids: readonly string[]) =>
    group.asks.filter((ask) => ids.includes(ask.interaction.id));
  const stackHeadline = (group: Extract<AskGroup, { kind: 'stack' }>) =>
    `${agentNames?.[group.asks[0].sessionId] ?? askerFallbackName(group.asks[0])} wants to run ${
      group.asks.length
    } things`;

  if (groups.length === 0) return <>{emptyState ?? null}</>;

  const hidden = Math.max(0, groups.length - MAX_CARDS);

  return (
    <motion.div data-slot="ask-list" className="flex flex-col gap-2">
      <AnimatePresence initial={false}>
        {groups
          .slice(0, MAX_CARDS)
          .map((group) =>
            group.kind === 'stack' && group.receipt !== undefined ? (
              <SettledAskStack
                key={group.key}
                asker={group.asks[0]}
                headline={stackHeadline(group)}
                receipt={group.receipt}
              />
            ) : group.kind === 'stack' ? (
              <AskStack
                key={group.key}
                asker={group.asks[0]}
                headline={stackHeadline(group)}
                items={group.asks.flatMap(stackItem)}
                onAllowAll={(ids) => void answerAll(drawn(group, ids), 'allow')}
                onDenyAll={(ids) => void answerAll(drawn(group, ids), 'deny')}
                {...(onOpenSession
                  ? { onOpenChat: () => onOpenSession(group.asks[0].sessionId) }
                  : {})}
                isAnswering={isAnswering}
                error={error}
              />
            ) : (
              <InteractionAsk
                key={group.key}
                ask={group.ask}
                {...(agentNames?.[group.ask.sessionId]
                  ? { agentName: agentNames[group.ask.sessionId] }
                  : {})}
                {...(onOpenSession ? { onOpenSession } : {})}
              />
            )
          )}
      </AnimatePresence>
      {hidden > 0 && (
        <p className="text-muted-foreground text-xs">
          {hidden === 1
            ? '1 more is waiting. Answer one to see it.'
            : `${hidden} more are waiting. Answer some to see them.`}
        </p>
      )}
    </motion.div>
  );
}

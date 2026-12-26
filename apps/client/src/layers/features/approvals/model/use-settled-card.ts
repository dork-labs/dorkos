/**
 * What a card shows, held still from the moment it can be answered.
 *
 * Some of a card arrives after it is drawn: what this browser is (`GET /api/config`: whether it
 * is on the network, whether a yes needs a password), the font its words are set in and, in a chat,
 * the names of what the agent read. Each can add a line above the answers or take one away. So a
 * card keeps its answers hidden until those are in, and then keeps what it showed: a later read
 * never moves an answer a person may already be reaching for.
 *
 * @module features/approvals/model/use-settled-card
 */
import { useEffect, useState } from 'react';
import type { PendingApproval } from '@dorkos/shared/approval-schemas';
import { useConfig } from '@/layers/entities/config';
import { usePendingApprovals } from '@/layers/entities/attention';

/** The longest a card waits for a chat's names, or for a font, before it goes without. */
const LONGEST_WAIT_MS = 1_000;

/** One card's facts. */
export interface SettledCard {
  /** The approval as the card draws it. */
  approval: PendingApproval;
  /** Whether this browser reached DorkOS over the network. */
  onNetwork: boolean;
  /** Whether the card may be answered yet. Once `true`, nothing here changes again. */
  settled: boolean;
}

/**
 * Whether the card's words are set in their own font: one that arrives later wraps them again. A
 * font is asked for when the words are first laid out, so this looks two frames after the card is
 * drawn. A page that can't say what it is loading has nothing to wait for.
 */
function useFontsReady(): boolean {
  const [ready, setReady] = useState(() => !('fonts' in document));
  useEffect(() => {
    if (ready) return;
    const done = () => setReady(true);
    const timer = setTimeout(done, LONGEST_WAIT_MS);
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => void document.fonts.ready.then(done));
    });
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
    };
  }, [ready]);
  return ready;
}

/**
 * A card's facts, kept as they were when the card could first be answered. Mount one per approval.
 *
 * It waits for the config read to finish, whichever way: until then DorkOS doesn't know which
 * answers this browser may give.
 *
 * @param approval - The approval, with its names once they are in.
 * @param namesReady - Whether the names are in, or not coming.
 */
export function useSettledCard(approval: PendingApproval, namesReady: boolean): SettledCard {
  const config = useConfig();
  const fontsReady = useFontsReady();
  const [kept, setKept] = useState<SettledCard>();
  if (kept) return kept;

  const context = config.data?.approvalAnswerContext;
  const now: SettledCard = {
    // Stream and transcript cards are neutral. Server config classifies this
    // browser without another list read replacing the arriving request.
    approval:
      approval.answerNeedsStepUp === undefined && context
        ? {
            ...approval,
            answerNeedsStepUp: context.answerNeedsStepUp,
            answeringFrom: context.answeringFrom,
          }
        : approval,
    // As `useOnNetwork` reads it: unknown is not the network, and the server's refusal is the floor.
    onNetwork: config.data?.callerRoute === 'lan',
    settled: namesReady && fontsReady && !config.isPending,
  };
  if (now.settled) setKept(now);
  return now;
}

/**
 * The names for a card drawn in a chat. A chat's stream has readers who may not see names, so its
 * card says only what kind of place was read; the person's own list has the names.
 *
 * @param approval - The approval, as the chat has it.
 * @returns The approval with its names when the list has them, and whether to stop waiting: they
 *   are in, the list can't be read, or a second has passed.
 */
export function useChatCardNames(approval: PendingApproval): {
  approval: PendingApproval;
  ready: boolean;
} {
  const { approvals, isError } = usePendingApprovals();
  const markReason = approvals.find((a) => a.approvalId === approval.approvalId)?.markReason;
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setWaited(true), LONGEST_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  return {
    approval: markReason ? { ...approval, markReason } : approval,
    ready: markReason !== undefined || isError || waited,
  };
}

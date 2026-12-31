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
import { useEffect, useState, type CSSProperties } from 'react';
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
  /** Whether the card may be answered yet. Once `true`, only {@link turnOver} changes again. */
  settled: boolean;
  /**
   * Set once a turn this card said a yes would cover is over, and never unset: the card stops
   * saying it, without moving anything.
   */
  turnOver: boolean;
  /** Set when a font was too late: the fonts the card stays in, so that one can't wrap it again. */
  fonts?: CSSProperties;
}

/** A font list without the web fonts that are not in yet. Their names are the quoted ones. */
function withoutLateFonts(variable: string): string {
  const faces = [...document.fonts].map(({ family, status }) => ({
    family: family.replace(/["']/g, ''),
    status,
  }));
  return getComputedStyle(document.documentElement)
    .getPropertyValue(variable)
    .split(',')
    .map((name) => name.trim())
    .filter((name) => {
      if (!/^["']/.test(name)) return true;
      const own = faces.filter(({ family }) => family === name.replace(/["']/g, ''));
      return (
        own.some(({ status }) => status === 'loaded') &&
        own.every(({ status }) => status !== 'loading')
      );
    })
    .join(', ');
}

/** The styles that keep a card in the fonts it has now. */
function fontsInHand(): CSSProperties {
  return {
    '--font-sans': withoutLateFonts('--font-sans'),
    '--font-mono': withoutLateFonts('--font-mono'),
    fontFamily: 'var(--font-sans)',
  } as CSSProperties;
}

/**
 * Whether the card's words are set in the font they will keep: one that arrives later wraps them
 * again. A font is asked for when the words are first laid out, so this looks two frames after the
 * card is drawn. After a second it stops waiting, and the card stays in the fonts it has. A page
 * that can't say what it is loading has nothing to wait for.
 */
function useFontsReady(): { ready: boolean; fonts?: CSSProperties } {
  const [state, setState] = useState<{ ready: boolean; fonts?: CSSProperties }>(() => ({
    ready: !('fonts' in document),
  }));
  useEffect(() => {
    if (state.ready) return;
    const timer = setTimeout(
      () => setState({ ready: true, fonts: fontsInHand() }),
      LONGEST_WAIT_MS
    );
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(
        () =>
          void document.fonts.ready.then(() =>
            setState((was) => (was.ready ? was : { ready: true }))
          )
      );
    });
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
    };
  }, [state.ready]);
  return state;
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
  const { ready: fontsReady, fonts } = useFontsReady();
  const [kept, setKept] = useState<SettledCard>();
  if (kept) {
    if (kept.turnOver || !kept.approval.coversTurn || approval.coversTurn) return kept;
    const over = { ...kept, turnOver: true };
    setKept(over);
    return over;
  }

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
    turnOver: false,
    fonts,
  };
  if (now.settled) setKept(now);
  return now;
}

/**
 * What only the person's own list knows of a card drawn in a chat. A chat's stream has readers who
 * may not see names or a room message's words, so its card says only what kind of place was read,
 * and that the words were left out; the list has both. The stream also sends a card once, so whether
 * a yes still covers the turn is the list's to say.
 *
 * @param approval - The approval, as the chat has it.
 * @returns The approval with both when the list has them, and whether to stop waiting: they
 *   are in, the list can't be read, or a second has passed.
 */
export function useChatCardNames(approval: PendingApproval): {
  approval: PendingApproval;
  ready: boolean;
} {
  const { approvals, isError } = usePendingApprovals();
  const listed = approvals.find((a) => a.approvalId === approval.approvalId);
  const markReason = listed?.markReason;
  const detail = approval.detailWithheld ? listed?.detail : undefined;
  const missing =
    (approval.markReason?.kind === 'reads' && !markReason) ||
    (approval.detailWithheld === true && detail === undefined);
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setWaited(true), LONGEST_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  return {
    approval: {
      ...approval,
      ...(markReason ? { markReason } : {}),
      ...(detail === undefined ? {} : { detail, detailWithheld: undefined }),
      ...(listed ? { coversTurn: listed.coversTurn } : {}),
    },
    ready: !missing || isError || waited,
  };
}

/**
 * What the "Ask less next time" panel says for each change a card may offer (spec `fewer-asks`
 * §8.4). The words a person confirms are shared with the server (`ask-less-words.ts`).
 *
 * @module features/approvals/lib/ask-less-copy
 */
import type { ApprovalMarkOffer, ApprovalMarkReason } from '@dorkos/shared/approval-schemas';
import {
  OUTSIDE_TEXT_OFF_ACTION,
  OUTSIDE_WRITERS_CONNECTION,
  OUTSIDE_WRITERS_HOST,
  OUTSIDE_WRITERS_MCP,
  outsideTextOffWords,
  trustConfirmWords,
  trustSubjectWarning,
  trustSubjectWords,
  type AskLessConfirmWords,
  type TrustSubject,
} from '@dorkos/shared/permissions';
import { readName } from './mark-reason-copy';

/** The button that opens the panel, and the panel's name. */
export const ASK_LESS_TRIGGER = 'Ask less next time';

/** The panel's first line. */
export const ASK_LESS_FIRST_LINE = 'For next time. This won’t answer the request.';

/** The panel on a device the change can't be made from. */
export const ASK_LESS_AWAY = 'To ask less, use the computer running DorkOS.';

/** The button while its change waits on the person's confirmation. */
export const ASK_LESS_WAITING = 'Waiting…';

/** In the button's place once the change is made. */
export const ASK_LESS_SAVED = 'Saved';

/** Takes the change back. */
export const ASK_LESS_UNDO = 'Undo';

/** Said aloud after a save. */
export const ASK_LESS_SAVED_ALOUD = 'Saved for next time. This request still needs your answer.';

/** A save that didn't land. */
export const ASK_LESS_FAILED = 'Couldn’t save that. Nothing changed.';

/** An Undo that didn't land. */
export const ASK_LESS_UNDO_FAILED = 'Couldn’t undo that. It’s still saved.';

/** Who can write in what an agent read, by the read's kind. */
const WRITERS: Partial<Record<'app' | 'code-host' | 'website' | 'mcp-server' | 'folder', string>> =
  {
    app: OUTSIDE_WRITERS_CONNECTION,
    'code-host': OUTSIDE_WRITERS_HOST,
    website: OUTSIDE_WRITERS_HOST,
    'mcp-server': OUTSIDE_WRITERS_MCP,
  };

/** One offer that saves from the card, as its row and its confirm say it. */
export interface AskLessSaveCopy {
  title: string;
  lines: string[];
  button: string;
  /** The button's full name, and the Undo's. */
  buttonName: string;
  undoName: string;
  confirm: AskLessConfirmWords;
}

/** One offer that opens Settings, as its row says it. */
export interface AskLessLinkCopy {
  title: string;
  lines: string[];
  link: string;
}

/** The place an offer trusts, as the shared words take it. */
function subjectOf({
  entry,
  names,
}: Extract<ApprovalMarkOffer, { kind: 'trust-place' }>): TrustSubject {
  return {
    kind: 'connection',
    app: names.app,
    account: names.account,
    ...(entry.scope ? { place: { ...entry.scope, name: names.place } } : {}),
  };
}

/**
 * The words for an offer the card saves itself.
 *
 * @param offer - The offer, from the server.
 */
export function saveCopy(
  offer: Extract<ApprovalMarkOffer, { kind: 'trust-place' | 'outside-text-off' }>
): AskLessSaveCopy {
  if (offer.kind === 'outside-text-off') {
    const agent = offer.agentName;
    return {
      title: `Only for ${agent}`,
      lines: [
        `${agent} won’t ask just because it read outside text.`,
        'Setup, other agents’ settings, spending and outside sends still ask.',
      ],
      button: OUTSIDE_TEXT_OFF_ACTION,
      buttonName: `${OUTSIDE_TEXT_OFF_ACTION} for ${agent}`,
      undoName: `Undo: ask about outside text for ${agent} again`,
      confirm: outsideTextOffWords(agent),
    };
  }
  const subject = subjectOf(offer);
  const words = trustSubjectWords(subject);
  const warning = trustSubjectWarning(subject);
  const what = offer.entry.scope?.kind === 'repo' ? 'its code' : 'it';
  return {
    title: `Trust ${words}`,
    lines: [
      `Every agent you made can read ${what} without asking first.`,
      ...(warning === undefined ? [] : [warning]),
    ],
    button: 'Trust this source',
    buttonName: `Trust this source: ${words}`,
    undoName: `Undo: trust ${words}`,
    confirm: trustConfirmWords(subject),
  };
}

/**
 * The words for an offer the person finishes in Settings.
 *
 * @param offer - The offer, from the server.
 * @param reason - Why the card asks, which names what was read.
 * @param agent - What the card calls the agent.
 */
export function linkCopy(
  offer: Extract<ApprovalMarkOffer, { kind: 'trust-pick' | 'trust-settings' }>,
  reason: ApprovalMarkReason | undefined,
  agent: string
): AskLessLinkCopy {
  if (offer.kind === 'trust-pick') {
    return {
      title: `Trust ${offer.app}`,
      lines: ['Pick one team, or the whole account.'],
      link: 'Choose what to trust',
    };
  }
  const only =
    reason?.kind === 'reads' && reason.more === 0 && reason.reads.length === 1
      ? reason.reads[0]
      : undefined;
  if (!only) {
    // A name keeps the case it was given; only the words that stand in for one start a sentence.
    const who = agent === 'this agent' ? 'This agent' : agent;
    return {
      title: 'Trust all of these sources',
      lines: [`${who} still asks if it reads one you don’t trust.`],
      link: 'Trust them in Settings',
    };
  }
  const writers = WRITERS[only.kind as keyof typeof WRITERS];
  return {
    title: `Trust ${readName(only)}`,
    lines: writers === undefined ? [] : [writers],
    link: 'Trust it in Settings',
  };
}

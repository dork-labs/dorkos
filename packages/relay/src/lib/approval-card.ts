/**
 * What an approval card in a chat app says, before a platform formats it.
 *
 * Slack and Telegram show the same words from the same source,
 * `@dorkos/shared/approval-request`. Each adapter brings only its own escaping,
 * its own size limit and its own buttons.
 *
 * @module relay/lib/approval-card
 */
import {
  canAllowRequest,
  describeApprovalRequest,
  missingRequestLine,
  requestNoteLabel,
  requestNotes,
  writeApprovalRequest,
} from '@dorkos/shared/approval-request';
import type { ApprovalData } from './payload-utils.js';

/** What a card says when its request does not fit in one message. */
const TOO_LONG_LINE = 'Too long to show here. Answer it in DorkOS.';

/** Most characters of a tool's name on a card that carries no request. */
const SHORT_NAME_LENGTH = 200;

/** A card that shows the whole request, and so offers Approve. */
interface AnswerableCard {
  canApprove: true;
  /** The tool's name, on one line. */
  toolName: string;
  /** The whole request, one argument to a line. */
  request: string;
  /** Each note with its label, whole, one line each. */
  notes: string[];
}

/** A card with no request on it, which offers only Deny. */
interface DenyOnlyCard {
  canApprove: false;
  /** The tool's name, on one line and shortened when it is very long. */
  toolName: string;
  /** Why there is no Approve, and what to do. */
  line: string;
}

/** The words of one approval card, not yet escaped for any platform. */
export type ApprovalCard = AnswerableCard | DenyOnlyCard;

/** Write any text on one line, with hidden characters and long blank runs in words. */
function oneLine(text: string): string {
  return writeApprovalRequest({ state: 'raw', text }) ?? '';
}

/**
 * A tool's name for a card that carries no request.
 *
 * @param toolName - The name, as the runtime spells it.
 */
export function shortToolName(toolName: string): string {
  const characters = [...oneLine(toolName)];
  return characters.length <= SHORT_NAME_LENGTH
    ? characters.join('')
    : `${characters.slice(0, SHORT_NAME_LENGTH - 1).join('')}\u2026`;
}

/**
 * Work out what an approval card says and whether it offers Approve.
 *
 * Approve is offered only on a card that shows the request and every note
 * whole. The platform decides what fits, on its own final text.
 *
 * @param data - The approval, from `extractApprovalData`.
 * @param fits - Whether the platform can send this card whole, after escaping.
 */
export function buildApprovalCard(
  data: ApprovalData,
  fits: (card: AnswerableCard) => boolean
): ApprovalCard {
  const description = describeApprovalRequest(data);
  const request = writeApprovalRequest(description);
  if (!canAllowRequest(description) || request === undefined) {
    return {
      canApprove: false,
      toolName: shortToolName(data.toolName),
      line: missingRequestLine('Deny'),
    };
  }
  const card: AnswerableCard = {
    canApprove: true,
    toolName: oneLine(data.toolName),
    request,
    notes: requestNotes(data).map((note) => `${requestNoteLabel(note)} ${oneLine(note.text)}`),
  };
  return fits(card)
    ? card
    : { canApprove: false, toolName: shortToolName(data.toolName), line: TOO_LONG_LINE };
}

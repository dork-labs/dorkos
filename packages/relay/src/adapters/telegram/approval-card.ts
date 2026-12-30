/**
 * The HTML of a Telegram approval card: the whole request, with the notes under it.
 *
 * @module relay/adapters/telegram/approval-card
 */
import { buildApprovalCard } from '../../lib/approval-card.js';
import type { ApprovalCard } from '../../lib/approval-card.js';
import { escapeHtml, TELEGRAM_HARD_LIMIT } from '../../lib/payload-utils.js';
import type { ApprovalData } from '../../lib/payload-utils.js';

/**
 * Write a card as Telegram HTML.
 *
 * Every word that came with the request sits escaped inside `<pre>` or `<code>`,
 * where Telegram draws it as typed: no links, mentions or styling.
 */
function cardHtml(card: ApprovalCard): string {
  const head = `<b>Tool Approval Required</b>\n` + `<code>${escapeHtml(card.toolName)}</code>\n\n`;
  if (!card.canApprove) return head + escapeHtml(card.line);
  const notes = card.notes.map((note) => `\n<code>${escapeHtml(note)}</code>`).join('');
  return `${head}<pre>${escapeHtml(card.request)}</pre>${notes}`;
}

/** The HTML of a Telegram approval card, and whether it offers Approve. */
interface TelegramApprovalCard {
  html: string;
  canApprove: boolean;
}

/**
 * Build a Telegram approval card.
 *
 * The limit is measured on the finished HTML, tags and entities included.
 * Telegram counts characters after it reads the HTML, so a card that fits here
 * always fits there.
 *
 * Exported as a pure function so the adapter compliance suite's
 * `approvalInputSafety` check exercises this real assembly.
 *
 * @param data - The approval, from `extractApprovalData`.
 */
export function buildTelegramApprovalCard(data: ApprovalData): TelegramApprovalCard {
  const card = buildApprovalCard(data, (whole) => cardHtml(whole).length <= TELEGRAM_HARD_LIMIT);
  return { html: cardHtml(card), canApprove: card.canApprove };
}

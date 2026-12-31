/**
 * Telegram tool approval handling.
 *
 * Sends the approval card for an `approval_required` StreamEvent with its inline
 * keyboard, and marks it when the ask times out.
 *
 * @module relay/adapters/telegram/approval
 */
import { randomBytes } from 'node:crypto';
import type { Bot } from 'grammy';
import type { RelayEnvelope } from '@dorkos/shared/relay-schemas';
import type { AdapterOutboundCallbacks, DeliveryResult, RelayLogger } from '../../types.js';
import { shortToolName } from '../../lib/approval-card.js';
import {
  escapeHtml,
  extractAgentIdFromEnvelope,
  extractSessionIdFromEnvelope,
} from '../../lib/payload-utils.js';
import type { ApprovalData } from '../../lib/payload-utils.js';
import { buildTelegramApprovalCard } from './approval-card.js';
import type { TelegramOutboundState } from './outbound.js';

/** Maximum age (ms) for callbackIdMap entries before auto-eviction. */
const CALLBACK_ID_TTL_MS = 15 * 60 * 1_000;

/** Options for rendering a Telegram approval card. */
interface ApprovalCardOptions {
  /** Grammy Bot instance. */
  bot: Bot;
  /** Telegram chat ID. */
  chatId: number;
  /** Parsed approval data from the approval_required event. */
  data: ApprovalData;
  /** The relay envelope (used to extract agentId/sessionId). */
  envelope: RelayEnvelope;
  /** The adapter's instance-scoped outbound state. */
  state: TelegramOutboundState;
  /** Outbound tracking callbacks. */
  callbacks: AdapterOutboundCallbacks;
  /** Delivery start timestamp for duration tracking. */
  startTime: number;
  /** Logger for surfacing delivery failures. */
  logger: RelayLogger;
}

/**
 * Send an approval card with its inline keyboard.
 *
 * A card that shows the whole request has Approve and Deny. Any other card has
 * only Deny.
 *
 * Uses a 12-character random short key stored in {@link TelegramOutboundState.callbackIdMap}
 * to work around Telegram's 64-byte `callback_data` limit. The short key is
 * evicted from the map after {@link CALLBACK_ID_TTL_MS} to prevent unbounded growth.
 *
 * @param opts - Approval card options
 */
export async function handleApprovalRequired(opts: ApprovalCardOptions): Promise<DeliveryResult> {
  const { bot, chatId, data, envelope, state, callbacks, startTime, logger } = opts;
  const agentId = extractAgentIdFromEnvelope(envelope) ?? 'unknown';
  const sessionId = extractSessionIdFromEnvelope(envelope) ?? 'unknown';
  const { html, canApprove } = buildTelegramApprovalCard(data);

  // Generate a short lookup key (12 hex chars = 6 bytes) for the 64-byte callback_data limit.
  // The full IDs are stored in state.callbackIdMap and evicted after CALLBACK_ID_TTL_MS.
  const shortKey = randomBytes(6).toString('hex');
  state.callbackIdMap.set(shortKey, {
    toolCallId: data.toolCallId,
    sessionId,
    agentId,
    canApprove,
  });
  setTimeout(() => state.callbackIdMap.delete(shortKey), CALLBACK_ID_TTL_MS);

  try {
    const sent = await bot.api.sendMessage(chatId, html, {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [
            ...(canApprove
              ? [{ text: 'Approve', callback_data: JSON.stringify({ k: shortKey, a: 1 }) }]
              : []),
            { text: 'Deny', callback_data: JSON.stringify({ k: shortKey, a: 0 }) },
          ],
        ],
      },
    } as Parameters<typeof bot.api.sendMessage>[2]);

    // Register timeout to auto-expire the approval card
    if (data.timeoutMs && data.timeoutMs > 0) {
      const timer = setTimeout(async () => {
        state.pendingApprovalTimeouts.delete(shortKey);
        state.callbackIdMap.delete(shortKey);
        try {
          await bot.api.editMessageText(
            chatId,
            sent.message_id,
            `\u23F0 <b>Tool Approval Timed Out</b>\n` +
              `<s><code>${escapeHtml(shortToolName(data.toolName))}</code></s>`,
            { parse_mode: 'HTML' }
          );
        } catch {
          // best-effort — message may have been deleted
        }
      }, data.timeoutMs);
      state.pendingApprovalTimeouts.set(shortKey, timer);
    }

    callbacks.trackOutbound();
    return { success: true, durationMs: Date.now() - startTime };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Loud by design: a swallowed approval card means the tool call hangs
    // until timeout with no user-visible signal anywhere.
    logger.error(
      `approval: failed to deliver approval card for tool '${data.toolName}' to chat ${chatId} — ` +
        `the tool call will hang until it times out: ${message}`
    );
    callbacks.recordError(err);
    return {
      success: false,
      error: message,
      durationMs: Date.now() - startTime,
    };
  }
}

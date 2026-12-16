import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import {
  beforeClaudePrompt,
  observeClaudeFirstResponse,
  type ClaudeModelAttempt,
} from '../../sdk/first-model-response.js';
import { keySourceBillsPerToken } from '../../messaging/per-token-billing.js';
import type { PumpLaunchPlan } from '../pump-launch.js';
import type { PumpDispatch, PumpQuery } from '../session-pump-contract.js';
import type { SessionBundle } from './state.js';

/** Attach evidence to the exact prompt consumed by the currently pinned pump. */
export function preparePumpPrompt(
  owner: SessionBundle,
  plan: PumpLaunchPlan,
  messageId: string,
  attempt: ClaudeModelAttempt | undefined,
  isCurrent: (owner: SessionBundle) => boolean
): PumpDispatch {
  const beforeSend =
    plan.substitution?.check ??
    beforeClaudePrompt(
      attempt,
      messageId,
      {
        model: plan.sdkOptions.model,
        accountRoot: plan.fingerprint.account.root,
        nativeChatId: plan.sdkOptions.resume ?? plan.sdkOptions.sessionId,
      },
      () =>
        isCurrent(owner) &&
        owner.pump.state !== 'reaped' &&
        owner.pump.state !== 'cold' &&
        owner.fingerprint?.live.model === plan.sdkOptions.model &&
        owner.fingerprint?.account.root === plan.fingerprint.account.root
          ? owner.live
          : undefined
    );
  return { content: plan.enrichedContent, messageId, beforeSend };
}

/** Update private receipts only from the owned process, before mapping or buffering output. */
export function observePumpResponse(
  bundle: SessionBundle,
  query: PumpQuery,
  message: SDKMessage
): void {
  const live = bundle.live;
  if (!live || query !== live) return;
  if (message.type === 'system' && message.subtype === 'init') {
    const source: unknown = (message as unknown as Record<string, unknown>).apiKeySource;
    const root = bundle.fingerprint?.account.root;
    bundle.recoveryBilling =
      root !== undefined &&
      typeof source === 'string' &&
      ['none', 'oauth', 'ANTHROPIC_API_KEY', 'user', 'project', 'org'].includes(source)
        ? { root, sessionId: message.session_id, perToken: keySourceBillsPerToken(source) }
        : undefined;
  }
  observeClaudeFirstResponse(live, message);
}

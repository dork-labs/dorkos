import type { ModelInfo, Query, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { SessionSettingsPort } from '@dorkos/shared/agent-runtime';
import { logger } from '../../../../lib/logger.js';
import { stopWasAimedAt, type AgentSession } from '../agent-types.js';
import { isCreditsClaudeRoot } from '../credits-root.js';

type ModelCapture = NonNullable<
  ReturnType<NonNullable<SessionSettingsPort['captureRuntimeModel']>>
>;

/** One exact ordinary Claude launch and its saved settings generation. */
export interface ClaudeModelAttempt {
  readonly chatId: string;
  readonly session: AgentSession;
  readonly settings: ModelCapture;
  isCurrent(): boolean;
}

const currentSends = new WeakMap<AgentSession, object>();
const observations = new WeakMap<Query, (message: SDKMessage) => void>();
const usedIds = new WeakMap<Query, Set<string>>();
const MAX_ATTEMPTS_PER_QUERY = 64;
const reportedModels = new WeakMap<object, readonly ModelInfo[]>();

/** Retain exact alias information from the existing startup probe, for this query only. */
export function recordClaudeModelAliases(query: object, models: readonly ModelInfo[]): void {
  reportedModels.set(query, models);
}

function answeredWithModel(query: Query, selected: string | undefined, actual: string): boolean {
  if (typeof actual !== 'string' || actual.length === 0) return false;
  if (selected === undefined || selected === actual) return true;
  const named = reportedModels.get(query)?.filter((row) => row.value === selected);
  return named?.length === 1 && named[0]?.resolvedModel === actual;
}

/** Capture the stored launch state before the adapter awaits its final plan. */
export function captureClaudeModelAttempt(
  port: SessionSettingsPort | undefined,
  chatId: string,
  session: AgentSession,
  override: string | undefined,
  ownsSession: () => boolean
): ClaudeModelAttempt | undefined {
  const send = {};
  currentSends.set(session, send);
  if (override !== undefined || session.sdkSessionId !== chatId) return;
  const settings = port?.captureRuntimeModel?.(chatId, 'claude-code');
  if (!settings?.attempt) return;
  return {
    chatId,
    session,
    settings,
    isCurrent: () =>
      currentSends.get(session) === send && ownsSession() && session.sdkSessionId === chatId,
  };
}

/** The final plan must deliberately address this native chat through its ordinary account route. */
export interface ClaudePromptPlan {
  readonly model: string | undefined;
  readonly accountRoot: string;
  readonly credits?: { check(): void; linked(): boolean } | undefined;
  readonly nativeChatId: string | undefined;
}

/**
 * Attach the first-attempt write to consumption of the exact held SDK input.
 * A replay with the same send UUID on one process has no independent proof.
 */
export function beforeClaudePrompt(
  attempt: ClaudeModelAttempt | undefined,
  messageId: string | undefined,
  plan: ClaudePromptPlan,
  currentQuery: () => Query | undefined
): (() => void) | undefined {
  if (
    !attempt ||
    !messageId ||
    plan.nativeChatId !== attempt.chatId ||
    isCreditsClaudeRoot(plan.accountRoot) !== !!plan.credits
  ) {
    const credits = plan.credits;
    if (!credits) return;
    return () => {
      credits.check();
      if (!currentQuery()) throw new Error('The Claude model or account changed before sending.');
    };
  }

  return () => {
    plan.credits?.check();
    const live = currentQuery();
    const { chatId, session, settings } = attempt;
    // The credits check verified the original row through any acknowledged
    // replacement. An unset choice can run the catalog suggestion without saving it.
    const selected = session.model;
    const owns = () =>
      (!plan.credits || (plan.credits.linked() && session.model === selected)) &&
      live !== undefined &&
      currentQuery() === live &&
      attempt.isCurrent() &&
      session.launchedAccountRoot === plan.accountRoot &&
      (session.accountRoot === undefined || session.accountRoot === plan.accountRoot) &&
      !stopWasAimedAt(session, live);
    const matches = plan.credits
      ? selected === undefined || selected === plan.model
      : (settings.model ?? undefined) === plan.model;
    if (!live || !owns() || !matches)
      throw new Error('The saved Claude model or account changed before sending.');
    const seen = usedIds.get(live) ?? new Set<string>();
    if (seen.has(messageId) || seen.size >= MAX_ATTEMPTS_PER_QUERY) return;
    const establish = settings.attempt?.();
    if (!establish) throw new Error('The saved Claude model changed before sending.');
    seen.add(messageId);
    usedIds.set(live, seen);
    observations.set(live, (message) => {
      if (!owns()) {
        observations.delete(live);
        return;
      }
      if (message.type === 'result' && message.user_message_uuid === messageId) {
        observations.delete(live);
        return;
      }
      if (
        message.type !== 'stream_event' ||
        message.parent_tool_use_id !== null ||
        message.session_id !== chatId ||
        message.user_message_uuid !== messageId ||
        message.resume_reason !== undefined ||
        (message.user_message_uuids !== undefined &&
          (message.user_message_uuids.length !== 1 ||
            message.user_message_uuids[0] !== messageId)) ||
        message.event.type !== 'message_start' ||
        message.event.message.role !== 'assistant' ||
        !answeredWithModel(live, plan.model, message.event.message.model) ||
        typeof message.event.message.id !== 'string' ||
        message.event.message.id.length === 0
      )
        return;

      observations.delete(live);
      try {
        establish();
      } catch {
        logger.warn('[claude-first-response] Could not record the first model response', {
          chatId,
        });
      }
    });
  };
}

/** Observe real SDK arrivals before the turn consumer can pause on a mapped event. */
export function observeClaudeFirstResponse(query: Query, message: SDKMessage): void {
  observations.get(query)?.(message);
}

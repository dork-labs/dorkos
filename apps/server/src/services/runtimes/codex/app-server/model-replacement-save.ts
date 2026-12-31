import type { SessionSettingsPort } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import type { CodexSessionRegistry } from '../session-registry.js';
import { CODEX_MODEL_CHANGED } from './launch-model.js';
import type { CodexTurnRequest } from '../transport/codex-transport.js';

/** Keep the turn's verified fallback local when a newer durable choice owns the next turn. */
export function prepareModelReplacement(
  port: SessionSettingsPort | undefined,
  sessionId: string,
  tracked: string | undefined,
  selected: string | undefined,
  mirror: (model: string) => void,
  owns?: (threadId?: string) => boolean
): Pick<CodexTurnRequest, 'onModelReplacement' | 'firstResponse'> {
  try {
    const snapshot = port?.captureCodexModel?.(sessionId);
    if (!snapshot) return {};
    const firstResponse =
      snapshot.attempt && owns ? { attempt: snapshot.attempt, owns } : undefined;
    // A tracked value may lag a concurrent PATCH. A per-turn override also
    // cannot replace an independently selected durable preference.
    if (snapshot.model !== null && (snapshot.model !== tracked || snapshot.model !== selected)) {
      return firstResponse ? { firstResponse: { ...firstResponse, owns: () => false } } : {};
    }
    return {
      ...(firstResponse && { firstResponse }),
      onModelReplacement(model) {
        if (snapshot.replaceIfCurrent(model)) mirror(model);
        else if (firstResponse) throw new Error('The saved choice changed.');
      },
    };
  } catch (error) {
    // A personal turn cannot assume an unreadable row predates birth tracking.
    return {
      ...(owns && {
        firstResponse: {
          owns,
          attempt() {
            throw error;
          },
        },
      }),
      onModelReplacement() {
        throw error;
      },
    };
  }
}

/** Keep a credits suggestion tied to the saved choice through the catalog, notice and prompt. */
export async function* prepareCreditsReplacement(
  registry: CodexSessionRegistry,
  port: SessionSettingsPort | undefined,
  sessionId: string,
  selected: string | undefined,
  temporary: boolean,
  linkCurrent: () => boolean,
  payerCurrent: () => boolean,
  decide: (remember: (model: string) => Promise<void>) => Promise<{
    model: string | undefined;
    swap?: { notice: StreamEvent | undefined; commit(): Promise<void> };
  }>
) {
  const snapshot = temporary ? undefined : port?.captureCodexModel?.(sessionId);
  let durable = snapshot?.model;
  let expected = selected;
  function current() {
    if (!linkCurrent()) return false;
    if (temporary) return true;
    const tracked = registry.get(sessionId);
    return (
      !!tracked &&
      tracked.model === expected &&
      (durable == null || durable === expected) &&
      port?.captureCodexModel?.(sessionId)?.model === durable
    );
  }

  const { model, swap } = await decide(async (replacement) => {
    if (temporary) return;
    if (snapshot) {
      if (!snapshot.replaceIfCurrent(replacement)) throw new Error(CODEX_MODEL_CHANGED.message);
      durable = replacement;
    } else if (port?.captureCodexModel) return; // Never create or rebind someone else's row.
    expected = replacement;
    registry.register(sessionId, { model: replacement });
    if (!snapshot) await port?.saveSessionSettings(sessionId, { model: replacement });
  });
  // Before turn/started a new thread still follows the default. After binding
  // it follows the actual thread instead, even if the default later changes.
  const beforeStart = () => payerCurrent() && current();
  if (swap?.notice && beforeStart()) yield swap.notice;
  if (!beforeStart()) {
    yield { type: 'error', data: CODEX_MODEL_CHANGED } satisfies StreamEvent;
    yield { type: 'done', data: { sessionId } } satisfies StreamEvent;
    return;
  }
  if (swap) await swap.commit();
  return {
    model,
    // A successful conditional replacement advances this same snapshot's predicate.
    // Recapturing here could attribute an answer to a different chat generation.
    tracking(owns?: (threadId?: string) => boolean) {
      const attempt = snapshot?.attempt;
      return {
        creditsModelCurrent: beforeStart,
        ...(attempt &&
          owns && {
            firstResponse: { attempt, owns: (threadId?: string) => current() && owns(threadId) },
          }),
      };
    },
  };
}

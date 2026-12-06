import type { SessionSettingsPort } from '@dorkos/shared/agent-runtime';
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

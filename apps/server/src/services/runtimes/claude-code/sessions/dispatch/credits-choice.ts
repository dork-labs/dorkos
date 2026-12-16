import type { SessionSettingsPort } from '@dorkos/shared/agent-runtime';
import type { AgentSession } from '../../agent-types.js';
import { logger } from '../../../../../lib/logger.js';

/** Hold the original saved choice through discovery, notice delivery and SDK input. */
export function captureCreditsChoice(
  port: SessionSettingsPort | undefined,
  id: string,
  session: AgentSession,
  ownsSession: () => boolean
) {
  const sdkId = session.sdkSessionId;
  const capture = () => port?.captureRuntimeModel?.(id, 'claude-code');
  const snapshot = capture();
  let expected = session.model;
  let durable = snapshot?.model;
  const changed = () => new Error('Your model changed. Send your message again.');
  function check() {
    if (
      !ownsSession() ||
      session.sdkSessionId !== sdkId ||
      session.model !== expected ||
      (durable != null && durable !== expected) ||
      (snapshot?.isCurrent ? !snapshot.isCurrent() : capture()?.model !== durable)
    )
      throw changed();
  }

  return {
    check,
    async remember(model: string) {
      check();
      if (snapshot) {
        if (!snapshot.replaceIfCurrent(model)) throw changed();
        durable = model;
      } else if (port?.captureRuntimeModel) {
        // A suggestion cannot create a binding or replace another owner's selection.
        return;
      }
      expected = session.model = model;
      if (snapshot) return;
      // Older settings ports can only save best-effort.
      try {
        await port?.saveSessionSettings(id, { model });
      } catch {
        logger.warn('[SessionStore] could not store the model credits ran', { sessionId: id });
      }
    },
  };
}

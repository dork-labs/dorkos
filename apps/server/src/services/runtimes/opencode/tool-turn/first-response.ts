/** Match native model usage to one dispatched request, independently of transcript mapping. */
import type { OpenCodeWireEvent } from '../events/event-mapper.js';
import { nativeId } from '../messaging/installed-command-bindings.js';
import type { OpenCodeTurnBody } from '../messaging/turn-input.js';
import { logger } from '../../../../lib/logger.js';

/** HTTP acceptance and SSE can arrive in either order. Neither proves an answer alone. */
export function firstOpenCodeResponse(sessionID: string, current: () => boolean) {
  let observe: ((event: OpenCodeWireEvent) => void) | undefined;
  return {
    observe(event: OpenCodeWireEvent) {
      observe?.(event);
    },
    begin(model: OpenCodeTurnBody['model'], attempt: () => () => void, commandId?: string) {
      if (!current()) throw new Error('The chat changed. Send your message again.');
      const messageID = commandId ?? nativeId('msg_');
      const establish = attempt();
      let accepted = false;
      let answered = false;
      function finish() {
        if (!accepted || !answered) return;
        answered = false;
        try {
          if (current()) establish();
        } catch {
          // The answer still belongs to the conversation even if the marker cannot be saved.
          logger.warn('[OpenCodeRuntime] could not record the first response');
        }
      }
      observe = (event) => {
        if (event.type === 'session.idle' || event.type === 'session.error') observe = undefined;
        if (!model || event.type !== 'message.updated') return;
        const { info } = event.properties;
        if (
          info.role !== 'assistant' ||
          typeof info.id !== 'string' ||
          !info.id.trim() ||
          info.id === messageID ||
          info.sessionID !== sessionID ||
          info.parentID !== messageID ||
          info.providerID !== model.providerID ||
          info.modelID !== model.modelID ||
          info.error ||
          info.summary ||
          info.finish !== 'stop' ||
          !Number.isFinite(info.time?.completed) ||
          !Number.isSafeInteger(info.tokens?.output) ||
          info.tokens.output <= 0
        )
          return;
        observe = undefined;
        answered = true;
        finish();
      };
      return {
        messageID,
        accept() {
          accepted = true;
          finish();
        },
      };
    },
  };
}

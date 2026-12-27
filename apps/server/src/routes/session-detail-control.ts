/**
 * What the chat detail doors on the capability mount do on this computer
 * (`services/core/runtime-doors/chat-detail-capabilities.ts`, DOR-4978): the
 * bodies of the hand routes `GET /:id/chat-messages` and `GET /:id/limit-history`,
 * moved. `routes/sessions.ts` wires it.
 *
 * @module routes/session-detail-control
 */
import type {
  ChatDetailControl,
  ChatDetailRefusal,
} from '../services/core/runtime-doors/chat-detail-capabilities.js';
import { boundaryRefusal } from '../lib/route-utils.js';
import { logger } from '../lib/logger.js';
import { RuntimeNotRegisteredError, runtimeRegistry } from '../services/core/runtime-registry.js';
import {
  AmbiguousSessionError,
  SessionDiscoveryUnavailableError,
} from '../services/session/resolution/session-lookup-error.js';
import { resolveSessionCwdOrDefault } from '../services/session/index.js';
import { getSessionLimitStore } from '../services/session/fleet/session-limit-store.js';
import { getChatMessageService } from '../services/conversations/chat-messages/chat-message-current.js';

/**
 * A runtime lookup's failure as the chain's error answer told it apart
 * (`middleware/error-handler.ts`), or `undefined` for any other error.
 */
function lookupRefusal(err: unknown): ChatDetailRefusal | undefined {
  if (err instanceof AmbiguousSessionError) return { refused: 'ambiguous' };
  if (err instanceof SessionDiscoveryUnavailableError) return { refused: 'history-unavailable' };
  if (err instanceof RuntimeNotRegisteredError) {
    return { refused: 'runtime-gone', runtime: err.runtime };
  }
  return undefined;
}

/**
 * The runtime a chat runs on, or the refusal its lookup answers. Anything else is thrown.
 * The other chat doors' work asks it too (`session-process-control.ts`).
 *
 * @param chatId - A chat id that parsed.
 */
export async function runtimeOf(chatId: string) {
  try {
    return await runtimeRegistry.resolveForSession(chatId);
  } catch (err) {
    const refusal = lookupRefusal(err);
    if (refusal) return refusal;
    throw err;
  }
}

/**
 * The chat detail doors' work, less the read rule the session routes hand in.
 *
 * @param mayReadChat - The session read guard's rule, as the turn controls read it.
 */
export function sessionDetailControl(
  mayReadChat: ChatDetailControl['mayReadChat']
): ChatDetailControl {
  return {
    mayReadChat,
    // What this chat sent other chats, and when another chat stopped it (spec
    // `spin-off-chats` §6): the Sent cards and the "Stopped by" lines.
    async chatActivity(chatId) {
      const service = getChatMessageService();
      if (!service) return { sent: [], stops: [] };
      // An id no runtime knows has sent nothing and been stopped by nobody.
      const canonical = await runtimeRegistry
        .resolveForSession(chatId)
        .then((runtime) => runtime.getInternalSessionId(chatId) ?? chatId)
        .catch(() => chatId);
      return service.activityOf(canonical);
    },
    // How past limits ended, for the transcript (spec claude-account-ui §7.1). The same
    // boundary judgement as `GET /:id/events`: a directory the caller named first, else the
    // one the chat's runtime places it in.
    async limitHistory(chatId, cwdParam) {
      const runtime = await runtimeOf(chatId);
      if ('refused' in runtime) return runtime;
      let cwd: string;
      try {
        cwd = await resolveSessionCwdOrDefault(runtime, chatId, cwdParam);
      } catch (err) {
        const refusal = lookupRefusal(err);
        if (refusal) return refusal;
        throw err;
      }
      const outside = await boundaryRefusal(cwd, { allowDorkHome: true });
      if (outside) {
        if (outside.code === 'outside_boundary') return { refused: 'outside-boundary' };
        return { refused: outside.code === 'invalid_request' ? 'null-byte' : 'folder-unreadable' };
      }
      const store = getSessionLimitStore();
      if (!store?.knowsSession(chatId)) return { refused: 'unknown-chat' };
      try {
        return { entries: store.history(chatId) };
      } catch (err) {
        logger.error('[session-continue] limit-history failed', {
          err: err instanceof Error ? err.message : String(err),
        });
        return { refused: 'history-failed' };
      }
    },
  };
}

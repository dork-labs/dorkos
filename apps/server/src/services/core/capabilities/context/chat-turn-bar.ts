/**
 * The `chat-turn` caller bar (`http.callerBar: 'chat-turn'`, DOR-3040): only a chat's own live
 * turn may call the capability, and the handler is told which chat that is.
 *
 * It runs inside `registry.invoke`, before the input is parsed and before the handler, whatever
 * door the call came through: the capability's REST path, `POST /api/capabilities/{id}/invoke`
 * (`dorkos call`) or an in-process call. The check is the shared `callerChatOf`
 * (`caller-chat.ts` beside it), the one `work-graph.record-pr` runs, so the chat comes
 * only from the verified agent token, never from the input, a header or a door's own context. A
 * session id or runtime principal beside the token may only add a refusal.
 *
 * Every refusal is the same fixed `CHAT_TOKEN_REQUIRED` (`403 chat_token_required` over HTTP),
 * decided before any lookup the handler makes, so it says nothing about the input. Why it was
 * refused is never sent or logged: the code alone says it. A registry composed without the
 * check's reads refuses the same way.
 *
 * On a pass the handler reads `context.chatTurn`: the chat and its agent home, frozen. The
 * registry sets it, and only on a capability that declares the bar.
 *
 * @module services/core/capabilities/context/chat-turn-bar
 */
import { PROBLEM_CODES } from '@dorkos/shared/problem';
import { callerChatOf, type CallerChatFacts, type ChatTurnPorts } from './caller-chat.js';
import type { CapabilityDeps } from '../capability-definition.js';
import { CapabilityToolError } from '../mcp-envelope.js';

declare module '../capability-definition.js' {
  interface CapabilityDeps {
    /** What the `chat-turn` caller bar reads (DOR-3040). Absent, the bar refuses every call. */
    chatTurnDeps?: ChatTurnPorts;
  }
}

declare module '../registry.js' {
  interface CapabilityHandlerContext {
    /**
     * Set by the registry, never by a caller: the calling chat the `chat-turn` bar resolved
     * from the verified agent token, frozen, and only on a capability that declares
     * `http.callerBar: 'chat-turn'`.
     */
    readonly chatTurn?: ChatTurn;
  }
}

/** The calling chat, as the `chat-turn` bar resolved it. */
export interface ChatTurn {
  /** The chat's current id, through recorded re-keys. */
  readonly chatId: string;
  /** The agent home the chat runs for: the token's own. */
  readonly agentPath: string;
}

/** The refusal code every `chat-turn` refusal carries. */
const CHAT_TOKEN_REQUIRED_CODE = 'CHAT_TOKEN_REQUIRED';

/** The one sentence every `chat-turn` refusal says. */
const CHAT_TOKEN_REQUIRED_MESSAGE = PROBLEM_CODES.chat_token_required.title;

/**
 * The calling chat, for a capability behind the `chat-turn` bar.
 *
 * @param deps - The registry's deps, for the bar's reads.
 * @param supplied - What the call's surface verified: the identity, and any session or principal.
 * @returns The calling chat, frozen.
 * @throws CapabilityToolError `CHAT_TOKEN_REQUIRED` for any caller that is not a chat's own
 *   live turn.
 */
export async function chatTurnOf(
  deps: Pick<CapabilityDeps, 'chatTurnDeps'>,
  supplied: CallerChatFacts
): Promise<ChatTurn> {
  const refused = new CapabilityToolError({
    code: CHAT_TOKEN_REQUIRED_CODE,
    error: CHAT_TOKEN_REQUIRED_MESSAGE,
  });
  // No identity is refused before the bar's reads are looked for, so a caller with no token
  // hears the same answer however the registry was composed.
  if (!supplied.identity || !deps.chatTurnDeps) throw refused;
  const caller = await callerChatOf(deps.chatTurnDeps, supplied);
  if (!caller.ok) throw refused;
  return Object.freeze({ chatId: caller.chatId, agentPath: caller.agentPath });
}

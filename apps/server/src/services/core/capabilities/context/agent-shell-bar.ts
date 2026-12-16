/**
 * The `agent-shell` caller bar (`http.callerBar: 'agent-shell'`, DOR-5645): the `chat-turn`
 * bar, for a command a chat's own live turn runs in its shell on this computer.
 *
 * It runs inside `registry.invoke`, before the input is parsed and before the handler. On top
 * of the `chat-turn` check (`callerChatOf`: the chat comes only from the verified agent token's
 * live hold, and the chat must be mid-turn for that agent), the request itself must be the
 * agent's shell: an HTTP request from this computer with no cookie, `Origin`, `Sec-Fetch-Site`
 * or program credential (`CapabilityRequestFacts.agentShellDoor`). A call that came any other
 * way (MCP, in-process, a browser page, the network) has no such fact and is refused.
 *
 * Every refusal is the fixed `CHAT_TOKEN_REQUIRED` (`403 chat_token_required`), decided before
 * any lookup the handler makes, but one: a token whose chat is the token's own agent's and is
 * simply no longer mid-turn answers `CALL_ENDED` (`409 call_ended`), so a command that outlived
 * its turn learns why. Why any other call was refused is never sent or logged.
 *
 * On a pass the handler reads `context.chatTurn`, exactly as behind the `chat-turn` bar.
 *
 * @module services/core/capabilities/context/agent-shell-bar
 */
import { PROBLEM_CODES } from '@dorkos/shared/problem';
import { callerChatOf, type CallerChatFacts } from './caller-chat.js';
import type { ChatTurn } from './chat-turn-bar.js';
import type { CapabilityDeps } from '../capability-definition.js';
import { CapabilityToolError } from '../mcp-envelope.js';
import type { ServerPrincipalProof } from '../../connections-lease/index.js';

declare module '../capability-definition.js' {
  interface CapabilityDeps {
    /**
     * The live turn's own connector principal for a chat (DOR-5645). Only the three capabilities
     * behind this bar read it (`connectors/agent-shell`), and only for the chat the bar resolved;
     * absent, they refuse. Boot composes it once (`startup/steps/work-graph.ts`).
     */
    agentShellPrincipals?: {
      readonly forChat: (chatId: string) => Promise<ServerPrincipalProof | undefined>;
    };
  }
}

/** What the bar reads beside the caller's verified facts. */
export interface AgentShellFacts extends CallerChatFacts {
  /** The HTTP door's facts; absent on MCP and in-process calls, which the bar refuses. */
  readonly request?: { readonly agentShellDoor: boolean };
}

/**
 * The calling chat, for a capability behind the `agent-shell` bar.
 *
 * @param deps - The registry's deps, for the `chat-turn` reads.
 * @param supplied - What the call's surface verified: the identity, any session or principal,
 *   and the HTTP request's facts.
 * @returns The calling chat, frozen.
 * @throws CapabilityToolError `CALL_ENDED` for the chat's own token after its turn ended, and
 *   `CHAT_TOKEN_REQUIRED` for any other caller that is not a command in a chat's live turn.
 */
export async function agentShellOf(
  deps: Pick<CapabilityDeps, 'chatTurnDeps'>,
  supplied: AgentShellFacts
): Promise<ChatTurn> {
  const refused = new CapabilityToolError({
    code: 'CHAT_TOKEN_REQUIRED',
    error: PROBLEM_CODES.chat_token_required.title,
  });
  // The door first, before any read: a browser page or another computer learns nothing more.
  if (supplied.request?.agentShellDoor !== true) throw refused;
  if (!supplied.identity || !deps.chatTurnDeps) throw refused;
  const caller = await callerChatOf(deps.chatTurnDeps, supplied);
  if (caller.ok) return Object.freeze({ chatId: caller.chatId, agentPath: caller.agentPath });
  if (caller.ended) {
    throw new CapabilityToolError({
      code: 'CALL_ENDED',
      error: PROBLEM_CODES.call_ended.title,
    });
  }
  throw refused;
}

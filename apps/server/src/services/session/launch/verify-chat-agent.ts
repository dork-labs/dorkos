/**
 * The chat-agent check moved to `packages/shared` (spec `turns-survive-restarts`
 * §3.4.1, T17c): it reads only what it is handed, so a space-side file calls it
 * there. This module keeps the turn-side callers' import path.
 *
 * @module services/session/launch/verify-chat-agent
 */
export {
  registeredChatAgentPath,
  registeredSpellingOf,
  verifyChatAgent,
  type ChatAgentRefusal,
  type VerifyChatAgentDeps,
  type VerifyChatAgentInput,
} from '@dorkos/shared/verify-chat-agent';

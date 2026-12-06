/**
 * Claude Code's `dontAsk` mode, "Never ask": what the agent's own allow rules
 * permit runs, and everything the Default mode would ask a person about is
 * refused instead (the SDK's "deny if not pre-approved"). DorkOS's own gate
 * refuses it too, should the CLI ever hand it a call (`resolveModeDecision`).
 *
 * Only a person sets it: `session_start` will not name it for another chat, and
 * a chat in it may only start chats that cannot ask either
 * (`conversations/chat-messages/spin-off/session-start-permission.ts`).
 */
export const CLAUDE_NEVER_ASK_MODE_ID = 'dontAsk';

/**
 * Whether a mode is one only a person picks, on the trust dial: "Never ask". An
 * agent cannot name it for a chat it starts, and an "Always allow" click does not
 * adopt it (a click that allowed one call is not a choice to refuse the rest).
 *
 * @param mode - A mode id.
 */
export function isClaudePersonOnlyMode(mode: string | undefined): boolean {
  return mode === CLAUDE_NEVER_ASK_MODE_ID;
}

/**
 * Claude Code's Auto mode. It declares the same asking and reach as Accept
 * edits, but it is not the same grant: under Auto a safety classifier approves
 * commands that Accept edits stops to ask a person about. So an Auto grant needs
 * a ceiling that is itself Auto, or one that never asks at all
 * (see the session start policy). Named by id because the difference is one the
 * declarations do not carry.
 */
export const CLAUDE_AUTO_MODE_ID = 'auto';

/** The mode a turn runs at when Auto cannot be trusted on its model. */
export const CLAUDE_AUTO_FALLBACK_MODE_ID = 'default';

import type { SessionBirthWriteContext } from './session-birth-write.js';

/**
 * A chat message that starts a new chat with another agent: its receipt is written now and the
 * target agent's first turn launches live. Defined beside the birth contexts so the launch path
 * reads it without importing the conversations side (C19).
 */
export type FreshDmBirth = Extract<SessionBirthWriteContext, { kind: 'chat-message' }> & {
  delivery: 'live-fresh';
  targetAgent: { id: string; path: string };
};

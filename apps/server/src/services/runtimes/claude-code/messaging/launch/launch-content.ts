/** Final launch prompt selection shared by the launch resolver's dispatch paths. */
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import { defuseFileReferences } from '@dorkos/shared/untrusted-text';
import { enrichContent } from '../../enrich-content.js';

/**
 * Keep real slash commands bare, and enrich ordinary messages with their context.
 * @param content - Original message words.
 * @param messageOpts - The send: its additional-context bag, and its room turn.
 * @param isCommandDispatch - Whether the resolver recognized a command dispatch.
 * @param asTyped - Whether the words go exactly as typed (`MessageOpts.asTyped`), else as words only.
 */
export function launchPrompt(
  content: string,
  messageOpts: Pick<MessageOpts, 'additionalContext' | 'roomTurn'> | undefined,
  isCommandDispatch: boolean,
  asTyped: boolean
): string {
  const words = asTyped ? content : defuseFileReferences(content);
  if (isCommandDispatch) {
    // DOR-107: a `/`-prefixed prompt must reach the CLI bare (leading whitespace
    // also breaks command parsing). NO context prepend on command turns. Retained.
    return words.trim();
  }
  // Context blocks defused always, and a leading `/` in a room post somebody other than the
  // person here wrote (DOR-2955, `enrich-content.ts`).
  const roomWords = messageOpts?.roomTurn?.untrustedText === true;
  return enrichContent(words, messageOpts?.additionalContext, roomWords);
}

/** Snapshot the selected revision and uploads before Send or Queue can yield. */
import { useSessionChatStore } from '@/layers/entities/session';
import type { ChatSessionOptions } from '../model/chat-types';

/**
 * The send for an installed command the person picked from the menu, while the
 * words still start with it: the choice to name, the attachments to carry, and
 * what to clear once the server accepts it. Nothing when the picked command is
 * no longer the message's first word.
 *
 * @param sessionId - The chat.
 * @param content - The words being sent.
 * @param transform - The composer's attachment transform, if any.
 */
export function prepareInstalledCommandSend(
  sessionId: string,
  content: string,
  transform: ChatSessionOptions['transformContent']
) {
  const draft = useSessionChatStore.getState().getSession(sessionId).packageCommand;
  if (!draft || content.trimStart().split(/\s/u, 1)[0] !== draft.token) return;
  let attachmentNote: string | undefined;
  let consumeFiles: (() => void) | undefined;
  return {
    choice: { kind: 'selected' as const, reference: draft.reference },
    transform:
      transform &&
      ((text: string) =>
        transform(text, (note, consume) => {
          attachmentNote = note;
          consumeFiles = consume;
        })),
    context(seed?: string) {
      return [seed, attachmentNote].filter(Boolean).join('\n\n') || undefined;
    },
    accepted(clear: boolean) {
      consumeFiles?.();
      const store = useSessionChatStore.getState();
      const current = store.getSession(sessionId);
      if (
        clear &&
        current.input.trim() === content.trim() &&
        current.packageCommand?.reference === draft.reference &&
        current.packageCommand.cwd === draft.cwd
      )
        store.updateSession(sessionId, { input: '' });
    },
  };
}

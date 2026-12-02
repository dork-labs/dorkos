/** Snapshot the selected revision and uploads before Send or Queue can yield. */
import { useSessionChatStore } from '@/layers/entities/session';
import type { ChatSessionOptions } from '../model/chat-types';
import type { PackageCommandRetryInput, SendMessageRequest } from '@dorkos/shared/schemas';

type SelectedCommand = Extract<SendMessageRequest['packageCommand'], { kind: 'selected' }>;

interface InstalledCommandSend {
  choice: SelectedCommand;
  transform?: ChatSessionOptions['transformContent'];
  accepted(clear: boolean): void;
  dropMissingDraft?(): void;
}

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
): InstalledCommandSend | undefined {
  const draft = useSessionChatStore.getState().getSession(sessionId).packageCommand;
  if (!draft || content.trimStart().split(/\s/u, 1)[0] !== draft.token) return;
  const attachments: NonNullable<SelectedCommand['attachments']> = [...(draft.attachments ?? [])];
  let consumeFiles: (() => void) | undefined;
  const finishSnapshot = (clear: boolean) => {
    const store = useSessionChatStore.getState();
    const current = store.getSession(sessionId);
    const clears =
      clear && current.input.trim() === content.trim() && current.packageCommand === draft;
    if (clears || draft.restoredId)
      store.updateSession(sessionId, {
        ...(clears && { input: '' }),
        ...(draft.restoredId && { finishedCommandDraft: draft.restoredId }),
      });
  };
  return {
    get choice() {
      return {
        ...selectedPackageCommand(draft.reference, attachments),
        ...(draft.restoredId && { restoredMessageId: draft.restoredId }),
      };
    },
    transform:
      transform &&
      ((text: string) =>
        transform(text, (filenames, consume) => {
          attachments.push(...filenames.map((filename) => ({ filename })));
          consumeFiles = consume;
        })),
    accepted(clear: boolean) {
      consumeFiles?.();
      finishSnapshot(clear);
    },
    dropMissingDraft() {
      if (draft.restoredId) finishSnapshot(true);
    },
  };
}

/** The original choice for a retry, decoupled from the current composer's files. */
export function prepareInstalledCommandRetry(
  input: PackageCommandRetryInput
): InstalledCommandSend {
  return {
    choice: selectedPackageCommand(input.reference, input.attachments ?? []),
    accepted: () => undefined,
  };
}

function selectedPackageCommand(
  reference: string,
  attachments: NonNullable<SelectedCommand['attachments']>
): SelectedCommand {
  return { kind: 'selected', reference, ...(attachments.length && { attachments }) };
}

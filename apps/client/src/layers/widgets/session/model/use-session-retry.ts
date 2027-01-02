import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { CREDITS_ACCOUNT_ID } from '@dorkos/shared/account-usage';
import type { ErrorEvent, QueuedMessage } from '@dorkos/shared/schemas';
import { useLatest, useStableCallback } from '@/layers/shared/lib';
import {
  useAgentBirthRecord,
  useAppStore,
  useTransport,
  type ChatMessage,
  type ChatStatus,
} from '@/layers/shared/model';
import { useSessionChatStore, useSessionStreamStore } from '@/layers/entities/session';
import {
  resolveSigninResumeText,
  resolveTransportRetryText,
  useSigninResumeClaim,
  type useChatSession,
} from '@/layers/features/chat';

type Session = ReturnType<typeof useChatSession>;
interface RetryOptions {
  sessionId: string | null;
  cwd: string | null;
  runtime: string | null;
  messages: ChatMessage[];
  status: ChatStatus;
  lastError?: ErrorEvent | null;
  serverQueue: readonly QueuedMessage[];
  restoredDrafts: readonly QueuedMessage[];
  submitContent: Session['submitContent'];
  retryMessage: Session['retryMessage'];
}

function lastUser(messages: ChatMessage[]): ChatMessage | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === 'user') return messages[i];
  }
}

function hasRefusedCommandDraft(state: RetryOptions): boolean {
  return (
    state.lastError?.reason === 'package-command-unavailable' &&
    state.restoredDrafts.some((row) => row.packageCommandRestored)
  );
}

/** Retry through the normal send path, looking up OpenCode picks by native message id. */
export function useSessionRetry(options: RetryOptions) {
  const transport = useTransport();
  const birth = useAgentBirthRecord(options.sessionId ?? '');
  const claim = useSigninResumeClaim();
  const latest = useLatest(options);
  const pending = useRef(new Set<string>());
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  function resumeText(state: RetryOptions) {
    return resolveSigninResumeText({
      messages: state.messages,
      status: state.status,
      lastErrorCategory: state.lastError?.category,
      queuedCount: state.serverQueue.length,
      draft: useSessionChatStore.getState().getSession(state.sessionId ?? '').input,
    });
  }

  async function resend(state: RetryOptions, text: string, kind: 'manual' | 'transport') {
    const { sessionId, cwd, runtime } = state;
    const target = lastUser(state.messages);
    const sendText = (state: RetryOptions) => {
      if (!text) return;
      return kind === 'transport' ? state.retryMessage(text) : state.submitContent(text);
    };
    if (hasRefusedCommandDraft(state)) return;
    if (!sessionId || !target || (runtime !== null && runtime !== 'opencode')) {
      return sendText(state);
    }
    if (target._streaming || pending.current.has(sessionId)) return;
    pending.current.add(sessionId);
    try {
      let input;
      try {
        const response = await transport.getMessages(sessionId, cwd ?? undefined, {
          packageCommandMessageId: target.id,
        });
        input = response.packageCommandRetry;
      } catch (error) {
        if ((error as { status?: number }).status !== 404) {
          if (mounted.current && latest.read().sessionId === sessionId)
            toast.error('Couldn’t load the command. Try again.');
          return;
        }
      }
      const current = latest.read();
      if (
        !mounted.current ||
        current.sessionId !== sessionId ||
        current.cwd !== cwd ||
        (current.runtime !== null && current.runtime !== 'opencode') ||
        current.status === 'streaming' ||
        hasRefusedCommandDraft(current) ||
        lastUser(current.messages)?.id !== target.id
      )
        return;
      if (input)
        await current.submitContent(input.content, {
          cwd: cwd ?? undefined,
          packageCommand: input,
        });
      else await sendText(current);
    } finally {
      pending.current.delete(sessionId);
    }
  }

  const handleRetry = useStableCallback(() => {
    const message = lastUser(options.messages);
    if (message) void resend(options, message.content, 'manual');
  })!;
  const handleTransportRetry = useStableCallback(() => {
    const text = resolveTransportRetryText(options.messages, birth);
    void resend(options, text ?? '', 'transport');
  })!;
  const handleSigninComplete = useStableCallback(() => {
    const sid = options.sessionId ?? '';
    // Signing in is the newer choice, so DorkOS credits held from a send that
    // never arrived are not asked for again (DOR-5849). A held sign-in stays.
    const { retryAccount, setRetryAccount } = useAppStore.getState();
    if (retryAccount?.sessionId === sid && retryAccount.id === CREDITS_ACCOUNT_ID)
      setRetryAccount(null);
    if (claim.claimedElsewhere(sid)) return false;
    const text = resumeText(options);
    if (text === null) return false;
    // OpenCode's sign-in card repairs its connection in Settings, then uses
    // handleRetry. Only delegated-login cards call this automatic continuation.
    if (options.runtime === 'opencode') return false;
    claim.claim(sid);
    void options.submitContent(text);
    return true;
  })!;
  return { handleRetry, handleTransportRetry, handleSigninComplete };
}

/** Keep restored files and the live row id when a person picks a new command revision. */
export function selectSessionPackageCommand(
  sessionId: string,
  cwd: string | null,
  row: { fullCommand: string; packageCommandReference?: string },
  input: string
): void {
  const store = useSessionChatStore.getState();
  const { packageCommand: current, finishedCommandDraft } = store.getSession(sessionId);
  const recovered = current?.cwd === cwd ? current : undefined;
  const restoredDrafts = useSessionStreamStore.getState().getSession(sessionId).restoredDrafts;
  const restoredId = restoredDrafts.some(
    (draft) => draft.id === recovered?.restoredId && draft.id !== finishedCommandDraft
  )
    ? recovered?.restoredId
    : undefined;
  store.updateSession(sessionId, {
    input,
    packageCommand:
      row.packageCommandReference && cwd
        ? {
            token: row.fullCommand,
            reference: row.packageCommandReference,
            cwd,
            attachments: recovered?.attachments,
            restoredId,
          }
        : undefined,
  });
}

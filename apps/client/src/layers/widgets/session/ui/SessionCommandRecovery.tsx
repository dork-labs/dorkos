import { useState } from 'react';
import { toast } from 'sonner';
import type { PackageCommandRetryInput, QueuedMessage } from '@dorkos/shared/schemas';
import { useSessionChatStore } from '@/layers/entities/session';
import { useLatest } from '@/layers/shared/lib';
import { useTransport } from '@/layers/shared/model';
import { Button, Notice } from '@/layers/shared/ui';

interface SessionCommandRecoveryProps {
  sessionId: string;
  cwd: string;
  restoredDrafts: readonly QueuedMessage[];
}

/** Offer exact command drafts without replacing composition already in progress. */
export function SessionCommandRecovery(props: SessionCommandRecoveryProps) {
  const { sessionId, cwd, restoredDrafts } = props;
  const transport = useTransport();
  const latest = useLatest(props);
  const draft = useSessionChatStore((state) => state.getSession(sessionId).input);
  const choice = useSessionChatStore((state) => state.getSession(sessionId).packageCommand);
  const recovery = useSessionChatStore(
    (state) => state.getSession(sessionId).packageCommandRecovery
  );
  const finished = useSessionChatStore((state) => state.getSession(sessionId).finishedCommandDraft);
  const attachments = choice?.cwd === cwd ? choice.attachments : undefined;
  const [loading, setLoading] = useState(false);

  function restore(input: PackageCommandRetryInput, restoredId?: string) {
    const store = useSessionChatStore.getState();
    const current = latest.read();
    if (
      current.sessionId !== sessionId ||
      current.cwd !== cwd ||
      store.getSession(sessionId).input ||
      (restoredId &&
        !current.restoredDrafts.some((row) => row.id === restoredId && row.packageCommandRestored))
    )
      return;
    store.updateSession(sessionId, {
      input: input.content,
      packageCommand: {
        token: '/' + input.name,
        reference: input.reference,
        cwd,
        attachments: input.attachments,
        restoredId,
      },
      ...(!restoredId && { packageCommandRecovery: undefined }),
    });
  }

  async function restoreQueued(id: string) {
    if (loading) return;
    setLoading(true);
    try {
      const response = await transport.getMessages(sessionId, cwd, {
        packageCommandMessageId: id,
        packageCommandSource: 'restored',
      });
      if (response.packageCommandRetry) restore(response.packageCommandRetry, id);
    } catch (error) {
      if ((error as { status?: number }).status === 404) {
        useSessionChatStore.getState().updateSession(sessionId, { finishedCommandDraft: id });
        toast.info('This command draft is no longer available.');
      } else toast.error('Couldn’t load the command draft. Try again.');
    } finally {
      setLoading(false);
    }
  }

  async function discardQueued(id: string) {
    if (loading) return;
    setLoading(true);
    try {
      await transport.removeQueuedMessage(sessionId, id);
      useSessionChatStore.getState().updateSession(sessionId, { finishedCommandDraft: id });
    } catch {
      toast.error('Couldn’t discard the command draft. Try again.');
    } finally {
      setLoading(false);
    }
  }

  // Older projections carry no exact recovery affordance.
  const restored = restoredDrafts.filter(
    (row) => row.packageCommandRestored && row.id !== choice?.restoredId && row.id !== finished
  );
  return (
    <>
      {restored.map((row) => (
        <Notice key={row.id} className="mx-4 mb-2 space-y-2">
          <p>Choose the command again or replace missing files.</p>
          <p className="truncate font-mono">{row.content}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={loading || Boolean(draft)}
              onClick={() => void restoreQueued(row.id)}
            >
              Restore draft
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={loading}
              onClick={() => void discardQueued(row.id)}
            >
              Discard draft
            </Button>
          </div>
        </Notice>
      ))}
      {recovery?.cwd === cwd && (
        <Notice className="mx-4 mb-2 space-y-2">
          <p className="truncate font-mono">{recovery.input.content}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={Boolean(draft)}
              onClick={() => restore(recovery.input)}
            >
              Restore command draft
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                useSessionChatStore.getState().updateSession(sessionId, {
                  packageCommandRecovery: undefined,
                })
              }
            >
              Discard draft
            </Button>
          </div>
        </Notice>
      )}
      {attachments?.length ? (
        <ul className="mx-4 mb-2 flex flex-wrap gap-2 text-sm" aria-label="Restored attachments">
          {attachments.map(({ filename }) => {
            const label = filename.replace(/^[a-f0-9]{8}-/u, '');
            return (
              <li key={filename} className="flex items-center gap-1">
                <span>{label}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Remove ${label}`}
                  onClick={() => {
                    const store = useSessionChatStore.getState();
                    const current = store.getSession(sessionId).packageCommand;
                    if (!current || current.cwd !== cwd) return;
                    store.updateSession(sessionId, {
                      packageCommand: {
                        ...current,
                        attachments: current.attachments?.filter(
                          (file) => file.filename !== filename
                        ),
                      },
                    });
                  }}
                >
                  Remove
                </Button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </>
  );
}

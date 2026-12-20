import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { CatalogEntry, CatalogInstance } from '@dorkos/shared/relay-schemas';
import { useQueryClient } from '@tanstack/react-query';
import { UNCLAIMED_CHATS_QUERY_KEY } from '@/layers/entities/binding';
import {
  useConfirmAdapterReferences,
  useRemoveAdapter,
  useToggleAdapter,
  useUpdateAdapterConfig,
} from '@/layers/entities/relay';
import { PausedConfirm } from './PausedConfirm';
import {
  ClaimFeed,
  hasNoOneListed,
  isOpenToAnyone,
  PanelFix,
  PanelMoreRow,
  PanelSection,
} from '@/layers/features/connections';
import { AdapterSetupWizard, ChatAppAnswerers, ChatAppRecent } from '@/layers/features/relay';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Button,
} from '@/layers/shared/ui';

interface ChatAppPanelProps {
  /** The chat app's catalog entry (its manifest and every setup of it). */
  entry: CatalogEntry;
  /** The setup this panel is about. */
  instance: CatalogInstance;
  /** Close the panel (after the chat app is removed). */
  onClose: () => void;
}

/**
 * A chat app's side panel (design record §5, §9). It asks a different
 * question from an account: who answers when someone messages the bot. People
 * who reached the bot and wait for an OK sit right under it, then what
 * happened lately. An open chat gets a lasting notice and quick fix. Who may
 * message the bot, group chats, the token and the rest of its setup are under
 * "More", in the setup wizard.
 */
export function ChatAppPanel({ entry, instance, onClose }: ChatAppPanelProps) {
  const { manifest } = entry;
  const toggle = useToggleAdapter();
  const updateConfig = useUpdateAdapterConfig();
  const remove = useRemoveAdapter();
  const confirm = useConfirmAdapterReferences();
  const queryClient = useQueryClient();
  const [wizard, setWizard] = useState<'edit' | 'add' | 'people' | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const broken = instance.status.state === 'error' || instance.status.state === 'disconnected';
  const setEnabled = (enabled: boolean) => toggle.mutate({ id: instance.id, enabled });

  return (
    <div className="space-y-7">
      {instance.confirmation ? (
        <PausedConfirm
          kind={manifest.displayName}
          name={instance.label ?? manifest.displayName}
          id={instance.id}
          confirmation={instance.confirmation}
          confirm={confirm}
        />
      ) : !instance.enabled ? (
        <PanelFix
          message="Paused. No messages go in or out."
          action="Resume"
          pending={toggle.isPending}
          onAction={() => setEnabled(true)}
        />
      ) : broken ? (
        <PanelFix
          // The bot's own error text (`status.lastError`) is written for
          // developers: the person reads one plain line and the one fix, and
          // the raw text waits under a collapsed "Details".
          message="Stopped working. Messages aren’t getting through."
          technicalDetail={instance.status.lastError}
          action="Check its settings"
          onAction={() => setWizard('edit')}
        />
      ) : isOpenToAnyone(entry, instance) ? (
        <PanelFix
          message="Anyone who finds this chat can message your agents."
          action="Only people I list"
          onAction={() =>
            updateConfig.mutate({ id: instance.id, config: { dmPolicy: 'allowlist' } })
          }
          pending={updateConfig.isPending}
          secondary={
            <Button
              size="sm"
              variant="secondary"
              className="h-auto min-h-8 max-w-full whitespace-normal max-md:min-h-11"
              onClick={() => setWizard('people')}
            >
              Add people
            </Button>
          }
        />
      ) : hasNoOneListed(entry, instance) ? (
        // Limited to a list that is empty, as a chat turned back on can be (DOR-3859).
        // "Including you": the owner's linked chat identity is attribution only,
        // never access, so the gate does not let the owner in either.
        <PanelFix
          message="No one can message it yet, including you. Add people to let them in."
          // Nothing is wrong: it waits on the person, so no warning (designer).
          tone="neutral"
          action="Add people"
          onAction={() => setWizard('people')}
        />
      ) : null}

      <PanelSection title="Who answers">
        <ChatAppAnswerers
          instance={instance}
          appName={manifest.displayName}
          emphasizePick={instance.enabled && !broken}
        />
      </PanelSection>

      <ClaimFeed enabled adapterId={instance.id} />

      <PanelSection title="Recently">
        <ChatAppRecent adapterId={instance.id} />
      </PanelSection>

      <Collapsible>
        <CollapsibleTrigger className="group/more text-muted-foreground hover:text-foreground focus-ring flex w-full items-center justify-between rounded-md py-1 text-sm font-semibold">
          More
          <ChevronRight
            className="size-4 transition-transform group-data-[state=open]/more:rotate-90"
            aria-hidden
          />
        </CollapsibleTrigger>
        <CollapsibleContent className="-mx-2 space-y-1 pt-2" data-testid="app-panel-more">
          <PanelMoreRow
            label="Settings"
            hint="Who can message it, group chats, and its token"
            onClick={() => setWizard('edit')}
          />
          {instance.enabled ? (
            <PanelMoreRow
              label="Pause"
              hint="No messages in or out until you resume"
              disabled={toggle.isPending}
              onClick={() => setEnabled(false)}
            />
          ) : (
            <PanelMoreRow
              label="Resume"
              disabled={toggle.isPending}
              onClick={() => setEnabled(true)}
            />
          )}
          {manifest.multiInstance && (
            <PanelMoreRow
              label={`Set up another ${manifest.displayName}`}
              onClick={() => setWizard('add')}
            />
          )}
          <PanelMoreRow label="Remove…" destructive onClick={() => setConfirmRemove(true)} />
        </CollapsibleContent>
      </Collapsible>

      {wizard && (
        <AdapterSetupWizard
          open
          onOpenChange={(open) => {
            if (!open) setWizard(null);
          }}
          manifest={manifest}
          existingInstance={
            wizard === 'add'
              ? undefined
              : wizard === 'people'
                ? {
                    ...instance,
                    config: { ...instance.config, dmPolicy: 'allowlist' },
                  }
                : instance
          }
          existingAdapterIds={entry.instances.map((candidate) => candidate.id)}
          {...(wizard === 'people' ? { focusField: 'dmAllowlist' } : {})}
        />
      )}

      <AlertDialog open={confirmRemove} onOpenChange={setConfirmRemove}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {manifest.displayName}?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                <p>It stops working and its settings are deleted.</p>
                <p>So are its recent deliveries.</p>
                <p>Its list of people who messaged it is deleted, names included.</p>
                <p>That includes anyone ignored or blocked.</p>
                <p>Messages sent to it after that reach nobody.</p>
                <p>If you set it up again, block anyone you blocked again.</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                remove.mutate(instance.id, {
                  onSuccess: () => {
                    // The server deleted this connection's waiting chats too
                    // (DOR-2608), and sends no event for it. Refetch, so a
                    // connection set up again under the same id starts empty.
                    void queryClient.invalidateQueries({
                      queryKey: [...UNCLAIMED_CHATS_QUERY_KEY],
                    });
                    onClose();
                  },
                });
              }}
            >
              Remove {manifest.displayName}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

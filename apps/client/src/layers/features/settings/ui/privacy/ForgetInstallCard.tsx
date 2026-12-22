import { useId, useState } from 'react';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  FieldCard,
  FieldCardContent,
  SettingRow,
  Spinner,
} from '@/layers/shared/ui';
import {
  useForgetTelemetryInstall,
  useTelemetryForgetStatus,
} from '../../model/use-telemetry-forget';

/** How long the "can take several days or more" line stays after a forget. PostHog names no fixed time. */
const DELETE_WINDOW_MS = 9 * 24 * 60 * 60 * 1000;

/** `Dec 18`: the forget's date in this computer's time. */
function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** Whether dorkos.ai may still be deleting what was sent before a forget at `iso`. */
function stillDeleting(iso: string): boolean {
  return Date.now() - new Date(iso).getTime() < DELETE_WINDOW_MS;
}

/**
 * "Forget this install" in Settings › Privacy & data (DOR-5010): a new anonymous id, and a request
 * that dorkos.ai delete what the old one sent. Shown only when the build offers it, whatever the
 * sharing switches say. Off while this computer is linked to an account, whose data stays with
 * the account.
 */
export function ForgetInstallCard() {
  const status = useTelemetryForgetStatus();
  const [open, setOpen] = useState(false);
  const linkedLineId = useId();

  const view = status.data;
  if (!view?.available) return null;

  const { linked, forgottenAt } = view;

  return (
    <FieldCard>
      <FieldCardContent>
        <SettingRow
          // Phones: the text first, the button under it at its own width.
          className="max-sm:flex-col max-sm:items-start"
          label="Forget this install"
          description={
            <>
              <span>
                Get a new anonymous id. dorkos.ai deletes this computer’s past usage data.
              </span>
              {forgottenAt && (
                <span className="mt-1 block">
                  {stillDeleting(forgottenAt)
                    ? `Forgotten on ${shortDate(forgottenAt)}. Old data can take several days or more to delete.`
                    : `Forgotten on ${shortDate(forgottenAt)}.`}
                </span>
              )}
              {linked && (
                <span id={linkedLineId} className="mt-1 block">
                  <span>Not available while this computer is linked to a DorkOS account.</span>{' '}
                  <span>
                    Its usage data stays until you delete the account (Settings › DorkOS account).
                  </span>
                </span>
              )}
            </>
          }
        >
          <Button
            type="button"
            size="sm"
            variant="secondary"
            aria-disabled={linked || undefined}
            aria-describedby={linked ? linkedLineId : undefined}
            className="shrink-0 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 max-sm:min-h-11"
            onClick={linked ? undefined : () => setOpen(true)}
          >
            Forget…
          </Button>
        </SettingRow>
      </FieldCardContent>
      {open && <ForgetInstallDialog onClose={() => setOpen(false)} />}
    </FieldCard>
  );
}

/** The confirm step: focus starts on Cancel, and a failure stays in the dialog with nothing changed. */
function ForgetInstallDialog({ onClose }: { onClose: () => void }) {
  const forget = useForgetTelemetryInstall();
  const pending = forget.isPending;
  const failed = forget.isError || forget.data?.ok === false;
  // dorkos.ai answered but can't delete yet: "couldn't reach" would be untrue.
  const notYet = forget.data?.ok === false && forget.data.reason === 'unavailable';

  const confirm = () => {
    forget.mutate(undefined, {
      onSuccess: (result) => {
        if (!result.ok) return;
        toast.success('This install is forgotten.');
        onClose();
      },
    });
  };

  return (
    <AlertDialog
      open
      onOpenChange={(next) => {
        if (!next && !pending) onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Forget this install?</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2">
              <p>You get a new anonymous id. dorkos.ai deletes past usage data.</p>
              <p>Deleting can take several days or more.</p>
              <p>Your chats and the usage history on this computer stay.</p>
              <p>Your sharing switches stay as they are. To stop sending, turn them off.</p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {failed && !pending && (
          <p role="alert" className="text-destructive text-sm">
            {notYet
              ? 'dorkos.ai can’t forget this install right now. Nothing changed. Try again later.'
              : 'Couldn’t reach dorkos.ai. Nothing changed. Try again.'}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending} className="max-sm:h-11">
            Cancel
          </AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            className="max-sm:h-11"
            disabled={pending}
            aria-busy={pending}
            onClick={confirm}
          >
            {pending && <Spinner size="sm" />}
            Forget this install
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

import { useId, useState } from 'react';
import { toast } from 'sonner';
import type {
  TelemetryForgetAccountState,
  TelemetryForgetResult,
} from '@dorkos/shared/telemetry-forget';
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

/** Why the button is off while this build can't forget a computer with an account link. */
const LINKED_OFF_LINES: readonly string[] = [
  'Not available while this computer is linked to a DorkOS account.',
  'Its usage data stays until you delete the account (Settings › DorkOS account).',
];

/** Why the button is off, for the two account states that turn it off in a build that can. */
const BLOCKED_LINES: Partial<Record<TelemetryForgetAccountState, readonly string[]>> = {
  linking: ['A link to a DorkOS account is waiting for approval. Finish or cancel it first.'],
  was_linked: [
    'This computer was linked to a DorkOS account, but isn’t now.',
    'Link it to that account again to use this (Settings › DorkOS account).',
  ],
};

/** The account can't match this computer's id: said first, before what to do about it. */
const NO_RECORD_LINE =
  'Not forgotten yet. Your DorkOS account doesn’t have this computer’s usage id.';

const LINK_AGAIN_LINE = 'Use Link again in Settings › DorkOS account, then forget this install.';

/** Linking again replaces this computer's key, which turns account remote access off. */
const REMOTE_ACCESS_LINE =
  'If you use remote access through your account, linking again turns it off.';

/** Why a forget isn't done, and what to do. */
function refusalLines(
  linked: boolean,
  reason: Extract<TelemetryForgetResult, { ok: false }>['reason'] | 'error'
): readonly string[] {
  switch (reason) {
    case 'not_linked':
      return [NO_RECORD_LINE, LINK_AGAIN_LINE, REMOTE_ACCESS_LINE];
    case 'not_linked_sharing_off':
      return [
        NO_RECORD_LINE,
        'Turn on feature-usage events and “Link usage data to your account” in Privacy & data.',
        'Then use Link again in Settings › DorkOS account, and forget this install.',
        REMOTE_ACCESS_LINE,
      ];
    case 'key_refused':
      return [
        'Your DorkOS account didn’t accept this computer. Nothing was forgotten.',
        LINK_AGAIN_LINE,
        REMOTE_ACCESS_LINE,
      ];
    case 'not_tied':
      return [
        'This computer’s usage data isn’t tied to your account.',
        'There’s nothing there to remove.',
      ];
    case 'rate_limited':
      return ['Too many tries. Nothing changed. Try again later.'];
    case 'linked':
      return LINKED_OFF_LINES;
    case 'linking':
    case 'was_linked':
      return BLOCKED_LINES[reason] ?? [];
    case 'unavailable':
      return linked
        ? ['Linked computers can’t be forgotten yet. Nothing changed. Try again later.']
        : ['dorkos.ai can’t forget this install right now. Nothing changed. Try again later.'];
    default:
      // The account may have taken the request and the answer got lost, so never "nothing changed".
      return linked
        ? [
            'Couldn’t confirm this with your DorkOS account.',
            'Try again. It’s safe to ask more than once.',
          ]
        : ['Couldn’t reach dorkos.ai. Nothing changed. Try again.'];
  }
}

/**
 * "Forget this install" in Settings › Privacy & data (DOR-5010): a new anonymous id, and a request
 * to delete what the old one sent. dorkos.ai deletes it, or on a computer linked to a DorkOS
 * account, it is removed from the account (DOR-5797). Shown only when the build offers it, whatever
 * the sharing switches say. Off for any computer with an account link, past, waiting or live, unless
 * the build can forget those. Then it is off only while a link waits for approval, and on a computer
 * that was linked and isn't now.
 */
export function ForgetInstallCard() {
  const status = useTelemetryForgetStatus();
  const [open, setOpen] = useState(false);
  const blockedLineId = useId();

  const view = status.data;
  if (!view?.available) return null;

  const { account, linkedAvailable, forgottenAt } = view;
  const linked = account === 'linked';
  // Linked once counts too: its data is in the account, and dorkos.ai is never asked for it.
  const inAccount = linkedAvailable && (linked || account === 'was_linked');
  const blocked = account === 'none' || linkedAvailable ? BLOCKED_LINES[account] : LINKED_OFF_LINES;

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
                {inAccount
                  ? 'Get a new anonymous id. This computer’s usage events are removed from your account.'
                  : 'Get a new anonymous id. dorkos.ai deletes this computer’s past usage data.'}
              </span>
              {forgottenAt && (
                <span className="mt-1 block">
                  {stillDeleting(forgottenAt)
                    ? `Forgotten on ${shortDate(forgottenAt)}. Old data can take several days or more to delete.`
                    : `Forgotten on ${shortDate(forgottenAt)}.`}
                </span>
              )}
              {blocked && (
                <span id={blockedLineId} className="mt-1 block">
                  {blocked.join(' ')}
                </span>
              )}
            </>
          }
        >
          <Button
            type="button"
            size="sm"
            variant="secondary"
            aria-disabled={blocked ? true : undefined}
            aria-describedby={blocked ? blockedLineId : undefined}
            className="shrink-0 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 max-sm:min-h-11"
            onClick={blocked ? undefined : () => setOpen(true)}
          >
            Forget…
          </Button>
        </SettingRow>
      </FieldCardContent>
      {open && <ForgetInstallDialog linked={linked} onClose={() => setOpen(false)} />}
    </FieldCard>
  );
}

/** The confirm step: focus starts on Cancel, and a failure stays in the dialog. */
function ForgetInstallDialog({ linked, onClose }: { linked: boolean; onClose: () => void }) {
  const forget = useForgetTelemetryInstall();
  const pending = forget.isPending;
  const refusal = forget.isError ? 'error' : forget.data?.ok === false && forget.data.reason;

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
              {linked ? (
                <>
                  <p>
                    You get a new anonymous id. This computer’s usage events leave your account.
                  </p>
                  <p>Removing them can take several days or more.</p>
                  <p>Usage events from before you linked may stay.</p>
                  <p>
                    Daily ping and install records stay. So do the latest counts on your account.
                  </p>
                  <p>Its saved facts, such as system and app version, stay too.</p>
                  <p>New usage data isn’t tied to your account until you link again.</p>
                </>
              ) : (
                <>
                  <p>You get a new anonymous id. dorkos.ai deletes past usage data.</p>
                  <p>Deleting can take several days or more.</p>
                </>
              )}
              <p>Your chats and the usage history on this computer stay.</p>
              <p>Your sharing switches stay as they are. To stop sending, turn them off.</p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {refusal && !pending && (
          <div role="alert" className="text-destructive space-y-1 text-sm">
            {refusalLines(linked, refusal).map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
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

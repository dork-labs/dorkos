import { useId, useState } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Checkbox,
  SwitchSettingRow,
} from '@/layers/shared/ui';
import { useSetWritesBack, useWritesBack } from '../../model/use-writes-back';
import { SwitchNotSaved } from './SwitchNotSaved';
import { TeamWritesSwitch } from './TeamWritesSwitch';

/** Props for {@link WritesBackBlock}. */
interface WritesBackBlockProps {
  /** The connected app the switch is for. */
  connectionId: string;
  /** The app's display name, e.g. "Linear". */
  appName: string;
  /** The account's own name, said when the person has more than one of this app. */
  accountLabel: string;
  /** The account on one line, with its address when it has one, for a yes that covers it. */
  accountName: string;
}

/**
 * The switch's label, also its accessible name.
 *
 * @internal Exported for testing.
 */
export const WRITES_BACK_LABEL = 'Let agents write back without asking';

/**
 * A connected app's writes-back switch (DOR-4794): when on, an agent whose
 * turn read only this app can add, edit or comment there without a card.
 * Sends, other apps and deletes still ask.
 *
 * Shown only for apps the server offers it for (Linear today): an app whose
 * writes are sends, like mail, never gets it.
 *
 * Off by default. Turning it on asks the person to confirm the app copies
 * nothing somewhere public on its own (DorkOS can't see an app's own syncs),
 * then "Confirm it's you"; turning it off is immediate.
 *
 * Under it sits the wider switch for the agents the person made
 * ({@link TeamWritesSwitch}), from the same read, so neither moves the other.
 */
export function WritesBackBlock({
  connectionId,
  appName,
  accountLabel,
  accountName,
}: WritesBackBlockProps) {
  const writesBack = useWritesBack(connectionId);
  const set = useSetWritesBack(connectionId);
  const [confirming, setConfirming] = useState(false);
  const state = writesBack.data;

  // Offered only for apps whose changes stay in the team's own workspace (Linear today); the
  // server says which, so a mail or chat app, whose writes are sends, never shows it.
  if (state?.supported === false) return null;
  if (state == null) {
    if (!writesBack.isError) return null;
    return (
      <p role="alert" className="flex flex-wrap items-center gap-x-2 text-sm">
        Couldn’t load this setting.
        <Button
          variant="link"
          size="xs"
          className="h-auto p-0"
          onClick={() => void writesBack.refetch()}
        >
          Retry
        </Button>
      </p>
    );
  }

  // While a change is on its way (or waits on "Confirm it's you"), show where it goes.
  const checked = set.isPending ? set.variables.writesBackUnasked : state.writesBackUnasked;
  const team = state.teamWrites;

  return (
    <div data-testid="writes-back-block" className="space-y-6">
      <div className="space-y-1">
        <SwitchSettingRow
          label={WRITES_BACK_LABEL}
          description={`For agents that read only ${appName}. Sends and deletes still ask.`}
          checked={checked}
          disabled={set.isPending}
          className="min-h-0 max-md:min-h-0"
          onCheckedChange={(next) => {
            if (next) setConfirming(true);
            else set.mutate({ writesBackUnasked: false });
          }}
        />
        <SwitchNotSaved error={set.error} />
      </div>
      {team?.supported && (
        <TeamWritesSwitch
          state={team}
          accountLabel={accountLabel}
          accountName={accountName}
          onRetry={() => void writesBack.refetch()}
        />
      )}
      <ConfirmWritesBack
        open={confirming}
        onOpenChange={setConfirming}
        appName={appName}
        onConfirm={() => set.mutate({ writesBackUnasked: true, confirmsNoOutsideSync: true })}
      />
    </div>
  );
}

/** The short confirm before turning it on: what changes, what still asks, and the sync check. */
function ConfirmWritesBack({
  open,
  onOpenChange,
  appName,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  appName: string;
  onConfirm: () => void;
}) {
  const checkId = useId();
  const [noOutsideSync, setNoOutsideSync] = useState(false);
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        // Every opening starts unticked: the person says it again each time.
        if (!next) setNoOutsideSync(false);
        onOpenChange(next);
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Let agents write back to {appName}?</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2">
              <p>
                Agents that only read {appName} can add, edit or comment there without asking you.
              </p>
              <p>Sends, other apps and deletes still ask.</p>
              <p>
                DorkOS can’t see if {appName} copies its content somewhere public, like a two-way
                GitHub sync.
              </p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="flex min-h-11 items-center gap-2">
          <Checkbox
            id={checkId}
            checked={noOutsideSync}
            onCheckedChange={(next) => setNoOutsideSync(next === true)}
          />
          <label htmlFor={checkId} className="text-sm">
            {appName} doesn’t copy its content anywhere public
          </label>
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={!noOutsideSync}
            onClick={() => {
              setNoOutsideSync(false);
              onConfirm();
            }}
          >
            Turn on
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

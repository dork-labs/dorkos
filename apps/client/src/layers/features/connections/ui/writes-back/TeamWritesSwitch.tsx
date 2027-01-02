import { useState } from 'react';
import type { ConnectorTeamWritesState } from '@dorkos/shared/connector-exclusion-schemas';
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
  SwitchSettingRow,
} from '@/layers/shared/ui';
import { useSetTeamWrites } from '../../model/use-writes-back';
import { SwitchNotSaved } from './SwitchNotSaved';
import {
  TEAM_WRITES_ALLOWS,
  TEAM_WRITES_INCLUDES,
  TEAM_WRITES_NO,
  TEAM_WRITES_QUESTION,
  TEAM_WRITES_YES,
  TeamWritesAsk,
} from './TeamWritesAsk';

/**
 * The switch's label, also its accessible name.
 *
 * @internal Exported for testing.
 */
export const TEAM_WRITES_LABEL = 'Let agents you made update issues without asking';

/** Props for {@link TeamWritesSwitch}. */
interface TeamWritesSwitchProps {
  /** The switch, as the server has it. */
  state: ConnectorTeamWritesState;
  /** The account's own name, in the switch's label when there is more than one account. */
  accountLabel: string;
  /** The account on one line, in the dialog: the person's yes is for this account alone. */
  accountName: string;
  /** Read the switch again, when DorkOS couldn't check the account. */
  onRetry: () => void;
}

/**
 * Linear's team-writes switch: when on, agents the person made create and edit
 * issues and comments there without a card, whatever they read. Deletes still
 * ask.
 *
 * Off by default, and held off until DorkOS has checked that the account's
 * issues aren't synced elsewhere. One that is on when that is lost stays on, and
 * says agents still ask. Turning it on opens the same words as the card under
 * Needs you, then "Confirm it's you"; turning it off is immediate.
 */
export function TeamWritesSwitch({
  state,
  accountLabel,
  accountName,
  onRetry,
}: TeamWritesSwitchProps) {
  const set = useSetTeamWrites(state.connectionId);
  const [confirming, setConfirming] = useState(false);
  // While a change is on its way (or waits on "Confirm it's you"), show where it goes.
  const checked = set.isPending ? set.variables : state.teamWritesUnasked;
  // Agents ask whatever the switch says, so its words must say that too.
  const stillAsks = state.checkUnreadable || !state.ready;
  // Held only from being turned on: a switch that is on can always be turned off.
  const held = stillAsks && !state.teamWritesUnasked;

  return (
    <div data-testid="team-writes-switch" className="space-y-1">
      <SwitchSettingRow
        label={
          state.severalAccounts ? `${TEAM_WRITES_LABEL} in ${accountLabel}` : TEAM_WRITES_LABEL
        }
        description={
          stillAsks ? (
            <StillAsksLine state={state} onRetry={onRetry} />
          ) : (
            <>
              <span className="block">{TEAM_WRITES_ALLOWS}</span>
              <span className="block">{TEAM_WRITES_INCLUDES}</span>
            </>
          )
        }
        checked={checked}
        disabled={held || set.isPending}
        className="min-h-0 max-md:min-h-0"
        onCheckedChange={(next) => {
          if (next) setConfirming(true);
          else set.mutate(false);
        }}
      />
      <SwitchNotSaved error={set.error} />
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{TEAM_WRITES_QUESTION}</AlertDialogTitle>
            <p className="text-sm font-medium break-words">{accountName}</p>
            <AlertDialogDescription asChild>
              <div>
                <TeamWritesAsk />
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            {/* First, so it is where the keyboard starts: never on the yes. */}
            <AlertDialogCancel>{TEAM_WRITES_NO}</AlertDialogCancel>
            <AlertDialogAction onClick={() => set.mutate(true)}>
              {TEAM_WRITES_YES}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** Why agents ask: what keeps the switch off, or what an "on" switch waits for. */
function StillAsksLine({
  state,
  onRetry,
}: {
  state: ConnectorTeamWritesState;
  onRetry: () => void;
}) {
  const on = state.teamWritesUnasked;
  if (state.checkUnreadable) {
    return (
      <span className="flex flex-wrap items-center gap-x-2">
        {on
          ? 'DorkOS couldn’t check this account, so agents still ask.'
          : 'DorkOS couldn’t check this account.'}
        <Button
          variant="link"
          size="xs"
          className="h-auto p-0 max-md:min-h-11"
          onClick={(event) => {
            // The row's text is its switch's label: a press here is never a press there.
            event.preventDefault();
            onRetry();
          }}
        >
          Try again
        </Button>
      </span>
    );
  }
  if (state.check && state.check.synced > 0) {
    return on
      ? 'Issues here sync to another app, so agents still ask.'
      : 'Issues here sync to another app, so this stays off.';
  }
  if (state.check?.waitingFor === 'agent-with-read') {
    return on
      ? 'Agents still ask. To check this account, DorkOS needs an agent with Read access.'
      : 'To check this account, DorkOS needs an agent with Read access.';
  }
  if (state.check?.waitingFor === 'agent-use') {
    return on
      ? 'Agents still ask. DorkOS checks this account as they use it.'
      : 'DorkOS checks this account as agents use it.';
  }
  return on
    ? 'DorkOS is still checking this account, so agents still ask.'
    : 'DorkOS is still checking this account.';
}

import { useEffect, useId, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import {
  TELEMETRY_DESTINATIONS_MAX,
  type TelemetrySinkView,
} from '@dorkos/shared/telemetry-destinations';
import { STEP_UP_NOT_CONFIRMED_MESSAGE, isStepUpNotConfirmed } from '@/layers/shared/lib';
import { Button, CollapsibleFieldCard, SettingRow, Skeleton, Switch } from '@/layers/shared/ui';
import { useTelemetrySinkView } from '@/layers/entities/config';
import { describedByWithKillSwitch } from '../../lib/kill-switch-line';
import { changeError, retryCouldHelp } from '../../lib/telemetry-destination-lines';
import {
  useSetTelemetryBuiltIn,
  useWaitingOnConfirm,
} from '../../model/use-telemetry-destinations';
import { AddDestinationForm } from './AddDestinationForm';
import { DestinationRow } from './DestinationRow';
import { RemoveDestinationDialog } from './RemoveDestinationDialog';

interface AdvancedTelemetrySectionProps {
  /** Start open. The Settings tab starts it closed; the Dev Playground opens it. */
  defaultOpen?: boolean;
}

/**
 * Privacy & Data → Advanced sharing: where the usage data a person shares goes. Whether dorkos.ai
 * stays one destination, and up to five of the owner's own. The server decides which changes wait
 * on "Confirm it's you"; what the environment decides shows locked, with the variable that set it.
 * Under the kill switch every on/off switch here shows off and locked, pointing at the tab's top
 * line; adding, editing and removing a destination still work (DOR-5745).
 *
 * Not just "Advanced": the Settings sidebar has an Advanced group, and two buttons with one name
 * in one dialog can't be told apart.
 */
export function AdvancedTelemetrySection({ defaultOpen = false }: AdvancedTelemetrySectionProps) {
  const [open, setOpen] = useState(defaultOpen);
  const view = useTelemetrySinkView();

  return (
    <CollapsibleFieldCard open={open} onOpenChange={setOpen} trigger="Advanced sharing">
      {view.isPending && <Skeleton className="h-14 w-full rounded-lg" />}
      {view.isError && (
        <div role="alert" className="space-y-2 text-sm">
          <div className="space-y-0.5">
            <p>Couldn’t load where usage data goes.</p>
            <p className="text-muted-foreground text-xs">{changeError(view.error)}</p>
          </div>
          {retryCouldHelp(view.error) && (
            <Button
              variant="secondary"
              size="sm"
              className="max-sm:h-11"
              onClick={() => view.refetch()}
            >
              Try again
            </Button>
          )}
        </div>
      )}
      {view.isSuccess && <AdvancedBody view={view.data} />}
    </CollapsibleFieldCard>
  );
}

/** The section once the view is in. Each direct child is one padded row of the card. */
function AdvancedBody({ view }: { view: TelemetrySinkView }) {
  const headingId = useId();
  const fullId = useId();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const full = view.destinations.length >= TELEMETRY_DESTINATIONS_MAX;
  const target = view.destinations.find((destination) => destination.id === removing);

  // Where focus goes once the form is gone. Set as it closes, used once the list has rendered
  // without it: a success arrives outside any press, so only an effect sees the button mounted.
  const focusAfterForm = useRef<'add' | 'heading' | null>(null);
  useEffect(() => {
    if (adding || focusAfterForm.current === null) return;
    const to = focusAfterForm.current;
    focusAfterForm.current = null;
    (to === 'add' ? addButton.current : heading.current)?.focus();
  }, [adding]);

  /** Close the form. After the add that fills the list, Add is off, so focus goes to the heading. */
  function closeForm(added: boolean) {
    const fills = added && view.destinations.length + 1 >= TELEMETRY_DESTINATIONS_MAX;
    focusAfterForm.current = fills ? 'heading' : 'add';
    setAdding(false);
  }

  return (
    <>
      <BuiltInRow view={view} />

      <section aria-labelledby={headingId} className="space-y-1">
        <h3 id={headingId} ref={heading} tabIndex={-1} className="text-sm font-medium outline-none">
          Your destinations
        </h3>
        {view.destinations.length === 0 ? (
          <p className="text-muted-foreground text-xs">
            None yet. Send the usage data you share to your own tools.
          </p>
        ) : (
          <>
            <p className="text-muted-foreground text-xs">
              Each gets the same usage data you share.
            </p>
            <ul className="space-y-4 pt-2">
              {view.destinations.map((destination) => (
                <DestinationRow
                  key={destination.id}
                  destination={destination}
                  killSwitch={view.killSwitch}
                  onRemove={() => {
                    opener.current = document.activeElement as HTMLElement | null;
                    setRemoving(destination.id);
                  }}
                />
              ))}
            </ul>
          </>
        )}
      </section>

      <div className="space-y-2">
        {adding ? (
          <AddDestinationForm onClose={closeForm} />
        ) : (
          <>
            <Button
              ref={addButton}
              type="button"
              variant="secondary"
              size="sm"
              className="max-sm:h-11"
              disabled={full}
              aria-describedby={full ? fullId : undefined}
              onClick={() => setAdding(true)}
            >
              <Plus className="size-(--size-icon-sm)" aria-hidden />
              Add destination
            </Button>
            {full && (
              <p id={fullId} className="text-muted-foreground text-xs">
                Up to {TELEMETRY_DESTINATIONS_MAX}. Remove one to add another.
              </p>
            )}
          </>
        )}
      </div>

      {target && (
        <RemoveDestinationDialog
          destination={target}
          onClose={() => setRemoving(null)}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const back = opener.current;
            if (back?.isConnected) back.focus();
            else heading.current?.focus();
          }}
        />
      )}
    </>
  );
}

/** Whether dorkos.ai stays a destination, locked when `DORKOS_TELEMETRY_SINK` decides it. */
function BuiltInRow({ view }: { view: TelemetrySinkView }) {
  const descriptionId = useId();
  const setBuiltIn = useSetTelemetryBuiltIn();
  const waiting = useWaitingOnConfirm(setBuiltIn.isPending);
  const locked = view.builtIn.source === 'env';
  const envVar = view.builtIn.envVar ?? 'DORKOS_TELEMETRY_SINK';
  const posthogHost = view.envPosthog?.host;

  return (
    <div className="space-y-1">
      <SettingRow
        label="Also send to DorkOS"
        description={
          <span id={descriptionId}>
            {locked
              ? `Set by ${envVar} on this computer.`
              : 'Usage data you share also goes to dorkos.ai.'}
          </span>
        }
      >
        <Switch
          checked={!view.killSwitch && view.builtIn.value === 'dorkos'}
          aria-label="Also send to DorkOS"
          aria-describedby={describedByWithKillSwitch(view.killSwitch, descriptionId)}
          disabled={locked || view.killSwitch || setBuiltIn.isPending}
          onCheckedChange={(on) => setBuiltIn.mutate(on)}
        />
      </SettingRow>
      {posthogHost && (
        <p className="text-muted-foreground text-xs [overflow-wrap:anywhere]">
          Also goes to PostHog at {posthogHost}.
        </p>
      )}
      {waiting && (
        <p role="status" className="text-muted-foreground text-xs">
          Confirm it’s you…
        </p>
      )}
      {setBuiltIn.isError &&
        (isStepUpNotConfirmed(setBuiltIn.error) ? (
          <p role="status" className="text-xs">
            {STEP_UP_NOT_CONFIRMED_MESSAGE}
          </p>
        ) : (
          <p role="alert" className="text-destructive text-xs">
            {changeError(setBuiltIn.error)}
          </p>
        ))}
    </div>
  );
}

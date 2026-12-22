import {
  Button,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/layers/shared/ui';
import { useUpdateConfig } from '@/layers/entities/config';

import { useReportCardShown } from '../model/use-report-card-shown';
import { TelemetryAccountLinkLine } from './TelemetryAccountLinkLine';
import { TelemetryPayloadDisclosure } from './TelemetryPayloadDisclosure';

/** Props for {@link TelemetryChoiceMoment}. */
interface TelemetryChoiceMomentProps {
  /** A stored "no" to linking analytics to the account. */
  linkTurnedOff: boolean;
}

/**
 * The explicit-choice first-run card (ADR 261122-133041): an official build
 * where the server's or this browser's locale or time zone points at the EU,
 * EEA, UK or Switzerland, or says nothing. Nothing is sent until a button is
 * pressed, and the two buttons carry equal weight: same style, same size.
 *
 * "Share" turns the three anonymous channels on; the account link then follows
 * them unless a stored "no" says otherwise. "Don't share" turns them off, and
 * the account link with them. Rendering it tells the server, once, which keeps
 * sending paused until an answer ({@link useReportCardShown}).
 */
export function TelemetryChoiceMoment({ linkTurnedOff }: TelemetryChoiceMomentProps) {
  const updateConfig = useUpdateConfig();
  useReportCardShown();

  const decline = () => {
    updateConfig.mutate({
      telemetry: {
        install: false,
        heartbeat: false,
        usage: false,
        linkAnalyticsToAccount: false,
        userHasDecided: true,
      },
    });
  };

  const share = () => {
    updateConfig.mutate({
      telemetry: { install: true, heartbeat: true, usage: true, userHasDecided: true },
    });
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Share anonymous usage data?</DialogTitle>
        <DialogDescription>
          A daily ping, package installs and feature use. Never your prompts, code or files.
          {/* Announced with the dialog. The host's DialogContent is shared by
              every moment, so the sentence joins the description here rather
              than through an extra aria-describedby id. */}{' '}
          <span className="sr-only">Nothing is sent until you choose.</span>
        </DialogDescription>
      </DialogHeader>

      {/* The visible copy of the sentence above; hidden from screen readers so
          it is not read twice. */}
      <p aria-hidden className="text-muted-foreground text-xs">
        Nothing is sent until you choose.
      </p>
      <TelemetryAccountLinkLine turnedOff={linkTurnedOff} variant="choice" />
      <TelemetryPayloadDisclosure />

      <DialogFooter className="gap-2 sm:items-center sm:justify-between">
        {updateConfig.isError ? (
          <p role="alert" className="text-status-warning-fg text-xs">
            Couldn’t save your choice. Try again.
          </p>
        ) : (
          <span aria-hidden />
        )}
        {/* Equal weight: both outline, both the same size, side by side on a
            wide screen and stacked on a phone. */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Button variant="secondary" size="sm" onClick={decline} disabled={updateConfig.isPending}>
            Don’t share
          </Button>
          <Button variant="secondary" size="sm" onClick={share} disabled={updateConfig.isPending}>
            Share
          </Button>
        </div>
      </DialogFooter>
    </>
  );
}

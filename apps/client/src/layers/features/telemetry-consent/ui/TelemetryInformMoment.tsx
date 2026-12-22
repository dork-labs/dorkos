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

/** Props for {@link TelemetryInformMoment}. */
interface TelemetryInformMomentProps {
  /** Close the card without changing anything. */
  onClose: () => void;
  /** A stored "no" to linking analytics to the account. */
  linkTurnedOff: boolean;
}

/**
 * The informing first-run card (ADR 261122-133041): an official build outside
 * the gated regions shares anonymous usage data by default, once this card has
 * rendered in a person's own window. It says so honestly, discloses the
 * account link, and turns everything off in one click.
 *
 * "Got it" changes nothing and only closes it. "Turn off sharing" records an
 * answer: every channel off, and the account link off with them, so nothing is
 * tied either. Rendering it tells the server, once ({@link useReportCardShown}).
 */
export function TelemetryInformMoment({ onClose, linkTurnedOff }: TelemetryInformMomentProps) {
  const updateConfig = useUpdateConfig();
  useReportCardShown();

  const turnOff = () => {
    updateConfig.mutate(
      {
        telemetry: {
          install: false,
          heartbeat: false,
          usage: false,
          linkAnalyticsToAccount: false,
          userHasDecided: true,
        },
      },
      { onSuccess: onClose }
    );
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>DorkOS shares anonymous usage data</DialogTitle>
        <DialogDescription>
          A daily ping, package installs and feature use. Never your prompts, code or files.
        </DialogDescription>
      </DialogHeader>

      <TelemetryAccountLinkLine turnedOff={linkTurnedOff} variant="inform" />
      <TelemetryPayloadDisclosure />

      {/* Stacked on a phone, primary on top, as the shared dialog footer does. */}
      <DialogFooter className="gap-2 sm:items-center sm:justify-between">
        {updateConfig.isError ? (
          <p role="alert" className="text-status-warning-fg text-xs">
            Couldn’t turn it off. Try again.
          </p>
        ) : (
          <span aria-hidden />
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" size="sm" onClick={turnOff} disabled={updateConfig.isPending}>
            Turn off sharing
          </Button>
          <Button size="sm" onClick={onClose} disabled={updateConfig.isPending}>
            Got it
          </Button>
        </div>
      </DialogFooter>
    </>
  );
}

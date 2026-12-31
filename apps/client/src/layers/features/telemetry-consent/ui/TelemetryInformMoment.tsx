import {
  Button,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/layers/shared/ui';
import { useUpdateConfig } from '@/layers/entities/config';

import type { SharingCardFacts } from '../model/card-variant';
import { useReportCardShown } from '../model/use-report-card-shown';
import { TelemetryAccountLinkLine } from './TelemetryAccountLinkLine';
import { TelemetryPayloadDisclosure } from './TelemetryPayloadDisclosure';

/** Props for {@link TelemetryInformMoment}. */
interface TelemetryInformMomentProps {
  /** Close the card without changing anything. */
  onClose: () => void;
  /** A stored "no" to linking analytics to the account. */
  linkTurnedOff: boolean;
  /** What the settings file changes about what the card says. */
  facts?: SharingCardFacts;
}

/** What a person calls each channel. */
const CHANNEL_NAMES = {
  install: 'package installs',
  heartbeat: 'the daily ping',
  usage: 'feature use',
} as const;

/**
 * The informing first-run card (ADR 261122-133041): an official build outside
 * the gated regions shares anonymous usage data by default, once this card has
 * rendered in a person's own window. It says so honestly, discloses the
 * account link, and turns everything off in one click.
 *
 * "Got it" changes nothing and only closes it. "Turn off sharing" records an
 * answer: every channel off, and the account link off with them, so nothing is
 * tied either. On an install an older version ran on it also asks for an
 * earlier `false` in the file to be set again, and it names any channel the
 * file turns off. Rendering it tells the server, once ({@link useReportCardShown}).
 */
export function TelemetryInformMoment({
  onClose,
  linkTurnedOff,
  facts,
}: TelemetryInformMomentProps) {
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

      {facts?.repeated && (
        <p className="text-muted-foreground text-xs">
          Turned any of this off in config.json before? Turn it off again, here or there.
        </p>
      )}
      {facts && facts.keptOff.length > 0 && (
        <p className="text-muted-foreground text-xs">
          Off in your config.json, so not shared:{' '}
          {facts.keptOff.map((channel) => CHANNEL_NAMES[channel]).join(', ')}.
        </p>
      )}
      {/* The account link follows usage sharing, so with it off nothing is tied. */}
      {!facts?.keptOff.includes('usage') && (
        <TelemetryAccountLinkLine turnedOff={linkTurnedOff} variant="inform" />
      )}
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

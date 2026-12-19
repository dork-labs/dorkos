import { useId } from 'react';
import {
  resolveAccountLinkConsent,
  resolveTier1ChannelConsent,
} from '@dorkos/shared/telemetry-consent';
import { STEP_UP_NOT_CONFIRMED_MESSAGE, isStepUpNotConfirmed } from '@/layers/shared/lib';
import { SettingRow, Switch } from '@/layers/shared/ui';
import { useConfig, useTelemetrySinkView } from '@/layers/entities/config';
import { changeError } from '../../lib/telemetry-destination-lines';
import {
  useSetTelemetryAccountLink,
  useTelemetryAccountLink,
} from '../../model/use-telemetry-account-link';
import { useWaitingOnConfirm } from '../../model/use-telemetry-destinations';

/**
 * Privacy & Data → whether linking this computer to a DorkOS account also ties its usage data
 * (DOR-5723). A stored "no" turns back on here, and only here: turning it on waits on "Confirm
 * it's you", and turning it off runs at once. Either way it only records the choice; the tie
 * happens at the next link.
 *
 * On a computer linked now, a yes waits for its next link, and the row says so and names the
 * step. The switch shows what is in force. The kill switches and feature-usage events off both keep it
 * off, so it shows off and can't be turned on, with the reason under it, as a destination does
 * under the kill switch.
 */
export function AccountLinkRow() {
  const descriptionId = useId();
  const { data: config } = useConfig();
  const { data: sinkView } = useTelemetrySinkView();
  const { data: accountLink } = useTelemetryAccountLink();
  const setLink = useSetTelemetryAccountLink();
  const confirming = useWaitingOnConfirm(setLink.isPending);

  const telemetry = config?.telemetry;
  const channelDefault = telemetry?.channelDefault;
  // The env kill switches live on the server; the sink view reports them.
  const killSwitch = sinkView?.killSwitch === true;
  const usageOn = resolveTier1ChannelConsent(telemetry, 'usage', {}, channelDefault);
  const blockedBy = killSwitch
    ? 'Telemetry is turned off on this computer.'
    : !usageOn
      ? 'Turn on feature-usage events to use this.'
      : null;
  const linked = blockedBy === null && resolveAccountLinkConsent(telemetry, {}, channelDefault);
  // On, on a computer linked now: the yes starts only at its next link, so say how.
  const waiting = linked && accountLink?.waitingForLink === true;

  return (
    <div className="space-y-1">
      <SettingRow
        label="Link usage data to your account"
        description={
          <span id={descriptionId}>
            <span>Ties feature-usage events to your DorkOS account the next time you link.</span>
            {blockedBy && <span className="mt-1 block">{blockedBy}</span>}
            {waiting && (
              <span className="mt-1 block">
                Not tied yet. Use Link again in Settings › DorkOS account to start it.
              </span>
            )}
          </span>
        }
      >
        <Switch
          checked={linked}
          aria-label="Link usage data to your account"
          aria-describedby={descriptionId}
          disabled={blockedBy !== null || config === undefined || setLink.isPending}
          onCheckedChange={(on) => setLink.mutate(on)}
        />
      </SettingRow>
      {confirming && (
        <p role="status" className="text-muted-foreground text-xs">
          Confirm it’s you…
        </p>
      )}
      {setLink.isError &&
        (isStepUpNotConfirmed(setLink.error) ? (
          <p role="status" className="text-xs">
            {STEP_UP_NOT_CONFIRMED_MESSAGE}
          </p>
        ) : (
          <p role="alert" className="text-destructive text-xs">
            {changeError(setLink.error)}
          </p>
        ))}
    </div>
  );
}

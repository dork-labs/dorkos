import { useId } from 'react';
import {
  resolveAccountLinkConsent,
  resolveTier1ChannelConsent,
} from '@dorkos/shared/telemetry-consent';
import { STEP_UP_NOT_CONFIRMED_MESSAGE, isStepUpNotConfirmed } from '@/layers/shared/lib';
import { SettingRow, Switch } from '@/layers/shared/ui';
import { useConfig, useTelemetrySinkView } from '@/layers/entities/config';
import { describedByWithKillSwitch } from '../../lib/kill-switch-line';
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
 * off, so it shows off and can't be turned on. Feature-usage events off says why under it; the kill
 * switch's reason is the tab's top line, which the switch points at.
 */
export function AccountLinkRow() {
  const descriptionId = useId();
  const { data: config } = useConfig();
  const sinkView = useTelemetrySinkView();
  const { data: accountLink } = useTelemetryAccountLink();
  const setLink = useSetTelemetryAccountLink();
  const confirming = useWaitingOnConfirm(setLink.isPending);

  const telemetry = config?.telemetry;
  const channelDefault = telemetry?.channelDefault;
  // The env kill switches live on the server; the sink view reports them. The tab's top line
  // says so, so the row adds no reason of its own. Until the view answers, it waits off.
  const killSwitch = sinkView.data?.killSwitch === true;
  const locked = killSwitch || sinkView.isPending;
  const usageOn = resolveTier1ChannelConsent(telemetry, 'usage', {}, channelDefault);
  const blockedBy = !usageOn ? 'Turn on feature-usage events to use this.' : null;
  const linked =
    !locked && blockedBy === null && resolveAccountLinkConsent(telemetry, {}, channelDefault);
  // On, on a computer linked now: the yes starts only at its next link, so say how.
  const waiting = linked && accountLink?.waitingForLink === true;

  return (
    // The card pads each direct child (`[&>*]:px-4`), which beats a padding on this div, so the
    // indent under feature-usage events sits one level in.
    <div>
      <div className="space-y-1 pl-4">
        <SettingRow
          label="Link usage data to your account"
          description={
            <span id={descriptionId}>
              <span>Ties feature-usage events to your DorkOS account the next time you link.</span>
              {blockedBy && !killSwitch && <span className="mt-1 block">{blockedBy}</span>}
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
            aria-describedby={describedByWithKillSwitch(killSwitch, descriptionId)}
            disabled={locked || blockedBy !== null || config === undefined || setLink.isPending}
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
    </div>
  );
}

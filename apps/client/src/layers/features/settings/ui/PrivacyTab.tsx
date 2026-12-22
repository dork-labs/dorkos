import { siteUrl } from '@dorkos/shared/links';
import { FieldCard, FieldCardContent, MoreDetails, SwitchSettingRow } from '@/layers/shared/ui';
import {
  useConfig,
  useUpdateConfig,
  useTelemetrySinkView,
  TelemetryChannelSample,
} from '@/layers/entities/config';
import { KILL_SWITCH_LINE_ID, describedByWithKillSwitch } from '../lib/kill-switch-line';
import { AccountLinkRow } from './privacy/AccountLinkRow';
import { AdvancedTelemetrySection } from './privacy/AdvancedTelemetrySection';
import { ForgetInstallCard } from './privacy/ForgetInstallCard';

/**
 * Privacy & Data settings tab. Live per-channel control over the first-party
 * outbound telemetry channels. Each switch has its own "See what's sent" sample, a
 * made-up example of that channel's message, so the user can read what each one
 * sends before turning it on (DOR-4999). Every toggle also records the shared
 * `telemetry.userHasDecided` gate, so flipping any switch here counts as an
 * explicit choice and the first-run consent notice never reappears.
 *
 * The three anonymous channels (install counts, daily ping, feature-usage events)
 * follow the build (ADR 261122-133041): on by default on an official build after
 * its notice or card, a choice in a gated region, off on a source build. The
 * switches show them as in force. Crash reports stay opt-in. Under feature-usage events, the
 * account link: a stored "no" turns back on there, at its own owner door (DOR-5723). The full contract
 * lives at https://dorkos.ai/telemetry.
 *
 * Advanced sharing (DOR-5000) holds where shared data goes: dorkos.ai, the owner's own
 * destinations, or both. Once it isn't dorkos.ai alone, no row here names dorkos.ai.
 *
 * "Forget this install" (DOR-5010) sits between the two, shown only when the build offers it.
 *
 * While DO_NOT_TRACK or a build or org kill switch is on, one line at the top says so, in place
 * of the explainer, and every sharing switch shows off and can't be changed (DOR-5745). Only the
 * controls dim, never the words. Until the sink view answers, the switches wait disabled, so a
 * stored "on" never shows and then snaps off.
 */
export function PrivacyTab() {
  const { data: config } = useConfig();
  const updateConfig = useUpdateConfig();

  const telemetry = config?.telemetry;
  const sinkView = useTelemetrySinkView();
  const sink = sinkView.data;
  // The env and org kill switches live on the server; the sink view reports them.
  const killSwitch = sink?.killSwitch === true;
  const locked = killSwitch || sinkView.isPending;
  const describedBy = describedByWithKillSwitch(killSwitch);
  /** What a channel switch shows: the stored choice, or off while the kill switch is on. */
  const shown = (stored: boolean | undefined) => !locked && (stored ?? false);
  // Where a crash report goes: dorkos.ai alone, the places under Advanced sharing, or nowhere.
  // Only the owner may read it; anyone else gets wording that names no place.
  const placesOn = sink?.destinations.filter((destination) => destination.enabled).length ?? 0;
  const goesTo = sinkView.isError
    ? 'unknown'
    : sink === undefined || (placesOn === 0 && sink.builtIn.value === 'dorkos')
      ? 'dorkos'
      : placesOn === 0 && sink.builtIn.value === 'none'
        ? 'nowhere'
        : 'places';

  /** Patch one channel and record that the user has made a telemetry choice. */
  const setChannel = (
    channel: 'install' | 'heartbeat' | 'errorReporting' | 'usage' | 'aiMetadata',
    value: boolean
  ) => {
    updateConfig.mutate({ telemetry: { [channel]: value, userHasDecided: true } });
  };

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        {/* No heading here: the Settings dialog draws the panel's own "Privacy
            & Data" header. This is the explainer that sits under it. */}
        {killSwitch ? (
          <div id={KILL_SWITCH_LINE_ID} className="bg-muted space-y-0.5 rounded-lg px-4 py-3">
            <p className="text-sm font-medium">Telemetry is off on this computer</p>
            <p className="text-muted-foreground text-xs">
              Nothing is sent. Your choices below return when it’s lifted. <ContractLink />.
            </p>
          </div>
        ) : (
          <p className="text-muted-foreground text-xs">
            Nothing is shared unless a switch below is on. <ContractLink />.
          </p>
        )}
        <MoreDetails className="text-xs">
          <p>
            The three count switches are anonymous. They never send prompts, code or file paths.
          </p>
          <p>The counts never send before the first-run notice.</p>
          <p>Crash reports and AI run data are separate. Both start off.</p>
        </MoreDetails>
      </div>

      <FieldCard>
        <FieldCardContent>
          <div className="space-y-2">
            <SwitchSettingRow
              label="Share anonymous install counts"
              description="Counts marketplace installs, to rank packages and spot broken ones."
              checked={shown(telemetry?.install)}
              onCheckedChange={(v) => setChannel('install', v)}
              disabled={locked || updateConfig.isPending}
              ariaDescribedBy={describedBy}
            />
            <TelemetryChannelSample channel="install" />
          </div>
          <div className="space-y-2">
            <SwitchSettingRow
              label="Share an anonymous daily ping"
              description="One anonymous ping a day, to count active installs."
              checked={shown(telemetry?.heartbeat)}
              onCheckedChange={(v) => setChannel('heartbeat', v)}
              disabled={locked || updateConfig.isPending}
              ariaDescribedBy={describedBy}
            />
            <TelemetryChannelSample channel="heartbeat" />
          </div>
          <div className="space-y-2">
            <SwitchSettingRow
              label="Share anonymous feature-usage events"
              description="Counts events like app start and finished setup, plus any install tag."
              checked={shown(telemetry?.usage)}
              onCheckedChange={(v) => setChannel('usage', v)}
              disabled={locked || updateConfig.isPending}
              ariaDescribedBy={describedBy}
            />
            <TelemetryChannelSample channel="usage" />
          </div>
          <AccountLinkRow />
          <div className="space-y-2">
            <SwitchSettingRow
              label="Share AI run metadata"
              description="Model, tokens, time, cost; tool kinds on some turns. Never your prompts, code or chats."
              checked={shown(telemetry?.aiMetadata)}
              onCheckedChange={(v) => setChannel('aiMetadata', v)}
              disabled={locked || updateConfig.isPending}
              ariaDescribedBy={describedBy}
            />
            <TelemetryChannelSample channel="aiMetadata" />
          </div>
          <div className="space-y-2">
            <SwitchSettingRow
              label="Share crash reports"
              description={
                goesTo === 'dorkos'
                  ? 'A scrubbed report to dorkos.ai when something breaks. No error messages or full file paths.'
                  : goesTo === 'places'
                    ? 'A scrubbed report to places under Advanced sharing. No error messages or full file paths.'
                    : goesTo === 'unknown'
                      ? 'A scrubbed report when something breaks. No error messages or full file paths.'
                      : 'Nothing is sent now. Add a place under Advanced sharing.'
              }
              checked={shown(telemetry?.errorReporting)}
              onCheckedChange={(v) => setChannel('errorReporting', v)}
              disabled={locked || updateConfig.isPending}
              ariaDescribedBy={describedBy}
            />
            <TelemetryChannelSample channel="errorReporting" />
          </div>
        </FieldCardContent>
      </FieldCard>

      <ForgetInstallCard />

      <AdvancedTelemetrySection />
    </div>
  );
}

/** The link to the full telemetry contract on dorkos.ai. */
function ContractLink() {
  return (
    <a
      href={siteUrl('/telemetry')}
      target="_blank"
      rel="noopener noreferrer"
      className="text-foreground underline underline-offset-2"
    >
      Read the full contract
    </a>
  );
}

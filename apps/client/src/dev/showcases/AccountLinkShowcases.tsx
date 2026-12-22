/**
 * Privacy & Data → the account link (DOR-5723), drawn without a server: each state is the real
 * Privacy tab over a playground transport that answers with a made-up telemetry answer and sink
 * view. The switch toggles in memory; turning it on skips "Confirm it's you" here.
 *
 * @module dev/showcases/AccountLinkShowcases
 */
import { useMemo } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { TelemetrySinkView } from '@dorkos/shared/telemetry-destinations';
import type { Transport } from '@dorkos/shared/transport';
import { PrivacyTab } from '@/layers/features/settings';
import { TransportProvider } from '@/layers/shared/model';
import { createPlaygroundTransport } from '../playground-transport';
import { PlaygroundSection } from '../PlaygroundSection';
import { ShowcaseDemo } from '../ShowcaseDemo';
import { ShowcaseLabel } from '../ShowcaseLabel';

/** A stored telemetry answer, as the config read returns it. */
type Telemetry = Record<string, unknown>;

/** A sink view with dorkos.ai as the only destination. */
function view(killSwitch: boolean): TelemetrySinkView {
  return {
    builtIn: { value: 'dorkos', source: 'config' },
    defaultOverride: false,
    killSwitch,
    envPosthog: null,
    destinations: [],
  };
}

/** A transport answering the config read, the sink view and the account-link door in memory. */
function accountLinkTransport(start: Telemetry, killSwitch: boolean, waiting: boolean): Transport {
  const base = createPlaygroundTransport();
  let telemetry = { ...start };
  return new Proxy(base, {
    get: (target, prop, receiver) => {
      if (prop === 'getConfig') {
        return async () => ({ ...(await target.getConfig()), telemetry });
      }
      if (prop === 'getTelemetrySinkView') return async () => view(killSwitch);
      if (prop === 'getTelemetryAccountLink') {
        return async () => ({
          linkAnalyticsToAccount: (telemetry.linkAnalyticsToAccount as boolean | undefined) ?? null,
          waitingForLink: waiting && telemetry.linkAnalyticsToAccount === true,
        });
      }
      if (prop === 'setTelemetryAccountLink') {
        return async (on: boolean) => {
          telemetry = { ...telemetry, linkAnalyticsToAccount: on };
          return { linkAnalyticsToAccount: on, waitingForLink: waiting && on };
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

/** One state: its own cache and transport. */
function Demo({
  testId,
  telemetry,
  killSwitch = false,
  waiting = false,
}: {
  testId: string;
  telemetry: Telemetry;
  killSwitch?: boolean;
  /** A linked computer, so a yes waits for its next link. */
  waiting?: boolean;
}) {
  const client = useMemo(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    []
  );
  const transport = useMemo(
    () => accountLinkTransport(telemetry, killSwitch, waiting),
    [telemetry, killSwitch, waiting]
  );
  return (
    <ShowcaseDemo responsive>
      <QueryClientProvider client={client}>
        <TransportProvider transport={transport}>
          <div data-testid={testId} className="w-[min(36rem,100%)]">
            <PrivacyTab />
          </div>
        </TransportProvider>
      </QueryClientProvider>
    </ShowcaseDemo>
  );
}

const SHARING = { userHasDecided: true, install: true, heartbeat: true, usage: true };
const LINKED: Telemetry = { ...SHARING, linkAnalyticsToAccount: true };
const SAID_NO: Telemetry = { ...SHARING, linkAnalyticsToAccount: false };
const USAGE_OFF: Telemetry = { ...SHARING, usage: false, linkAnalyticsToAccount: true };

/** The account-link row in each state it can reach, inside the real Privacy tab. */
export function AccountLinkShowcases() {
  return (
    <PlaygroundSection
      title="Privacy & Data: Link usage data to your account"
      description="Turn a stored no to linking usage data back on, and off again. A kill switch or feature-usage events off keeps it off and says why."
    >
      <ShowcaseLabel>On</ShowcaseLabel>
      <Demo testId="account-link-on" telemetry={LINKED} />
      <ShowcaseLabel>A stored no: off, and can be turned back on</ShowcaseLabel>
      <Demo testId="account-link-off" telemetry={SAID_NO} />
      <ShowcaseLabel>Turned back on while linked: waits for the next link</ShowcaseLabel>
      <Demo testId="account-link-waiting" telemetry={LINKED} waiting />
      <ShowcaseLabel>Kill switch on: off and disabled</ShowcaseLabel>
      <Demo testId="account-link-kill-switch" telemetry={LINKED} killSwitch />
      <ShowcaseLabel>Feature-usage events off: off and disabled</ShowcaseLabel>
      <Demo testId="account-link-usage-off" telemetry={USAGE_OFF} />
    </PlaygroundSection>
  );
}

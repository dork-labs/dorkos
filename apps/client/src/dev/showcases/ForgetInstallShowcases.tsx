/**
 * Privacy & Data → Forget this install (DOR-5010), drawn without a server: each state is the real
 * card over a playground transport that answers with a made-up forget status.
 *
 * @module dev/showcases/ForgetInstallShowcases
 */
import { useMemo } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { TelemetryForgetResult, TelemetryForgetStatus } from '@dorkos/shared/telemetry-forget';
import type { Transport } from '@dorkos/shared/transport';
import { ForgetInstallCard } from '@/layers/features/settings';
import { TransportProvider } from '@/layers/shared/model';
import { createPlaygroundTransport } from '../playground-transport';
import { PlaygroundSection } from '../PlaygroundSection';
import { ShowcaseDemo } from '../ShowcaseDemo';
import { ShowcaseLabel } from '../ShowcaseLabel';

const TWO_DAYS_MS = 2 * 24 * 60 * 60 * 1000;

/** A transport answering the two forget doors with a fixed status and forget result. */
function forgetTransport(status: TelemetryForgetStatus, result: TelemetryForgetResult): Transport {
  return new Proxy(createPlaygroundTransport(), {
    get: (target, prop, receiver) => {
      if (prop === 'getTelemetryForgetStatus') return async () => status;
      if (prop === 'forgetTelemetryInstall') return async () => result;
      return Reflect.get(target, prop, receiver);
    },
  });
}

/** One state: its own cache and transport. */
function Demo({
  testId,
  status,
  result = { ok: true } as TelemetryForgetResult,
}: {
  testId: string;
  status: TelemetryForgetStatus;
  result?: TelemetryForgetResult;
}) {
  const client = useMemo(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    []
  );
  const transport = useMemo(() => forgetTransport(status, result), [status, result]);
  return (
    <ShowcaseDemo responsive>
      <QueryClientProvider client={client}>
        <TransportProvider transport={transport}>
          <div data-testid={testId} className="w-[min(36rem,100%)]">
            <ForgetInstallCard />
          </div>
        </TransportProvider>
      </QueryClientProvider>
    </ShowcaseDemo>
  );
}

const READY: TelemetryForgetStatus = { available: true, linked: false, forgottenAt: null };
const AFTER_FORGET: TelemetryForgetStatus = {
  available: true,
  linked: false,
  forgottenAt: new Date(Date.now() - TWO_DAYS_MS).toISOString(),
};
const LINKED: TelemetryForgetStatus = { available: true, linked: true, forgottenAt: null };
const OFFLINE: TelemetryForgetResult = { ok: false, reason: 'unreachable' };
const NOT_YET: TelemetryForgetResult = { ok: false, reason: 'unavailable' };

/** The Forget this install card in each state it can reach. */
export function ForgetInstallShowcases() {
  return (
    <PlaygroundSection
      title="Privacy & Data: Forget this install"
      description="A new anonymous id, and a request that dorkos.ai delete what the old one sent. Press Forget, then Forget this install: the last two are refused."
    >
      <ShowcaseLabel>Ready</ShowcaseLabel>
      <Demo testId="forget-install-ready" status={READY} />
      <ShowcaseLabel>Two days after a forget</ShowcaseLabel>
      <Demo testId="forget-install-after-forget" status={AFTER_FORGET} />
      <ShowcaseLabel>Linked to an account: the button is off</ShowcaseLabel>
      <Demo testId="forget-install-linked" status={LINKED} />
      <ShowcaseLabel>Offline: the dialog keeps the error</ShowcaseLabel>
      <Demo testId="forget-install-offline" status={READY} result={OFFLINE} />
      <ShowcaseLabel>dorkos.ai can’t forget right now: nothing changes</ShowcaseLabel>
      <Demo testId="forget-install-not-yet" status={READY} result={NOT_YET} />
    </PlaygroundSection>
  );
}

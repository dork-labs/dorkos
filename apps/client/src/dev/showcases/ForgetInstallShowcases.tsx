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

const READY: TelemetryForgetStatus = {
  available: true,
  linkedAvailable: true,
  account: 'none',
  forgottenAt: null,
};
const AFTER_FORGET: TelemetryForgetStatus = {
  ...READY,
  forgottenAt: new Date(Date.now() - TWO_DAYS_MS).toISOString(),
};
const LINKED: TelemetryForgetStatus = { ...READY, account: 'linked' };
const LINKED_OFF: TelemetryForgetStatus = { ...LINKED, linkedAvailable: false };
const LINKED_AFTER_FORGET: TelemetryForgetStatus = { ...AFTER_FORGET, account: 'linked' };
const LINKING: TelemetryForgetStatus = { ...READY, account: 'linking' };
const WAS_LINKED: TelemetryForgetStatus = { ...READY, account: 'was_linked' };
const OFFLINE: TelemetryForgetResult = { ok: false, reason: 'unreachable' };
const NOT_YET: TelemetryForgetResult = { ok: false, reason: 'unavailable' };
const NOT_LINKED: TelemetryForgetResult = { ok: false, reason: 'not_linked' };
const SHARING_OFF: TelemetryForgetResult = { ok: false, reason: 'not_linked_sharing_off' };
const NOT_TIED: TelemetryForgetResult = { ok: false, reason: 'not_tied' };
const REFUSED: TelemetryForgetResult = { ok: false, reason: 'key_refused' };
const TOO_MANY: TelemetryForgetResult = { ok: false, reason: 'rate_limited' };

/** The Forget this install card in each state it can reach. */
export function ForgetInstallShowcases() {
  return (
    <PlaygroundSection
      title="Privacy & Data: Forget this install"
      description="A new anonymous id, and a request to delete what the old one sent. Press Forget, then Forget this install, to see each refusal."
    >
      <ShowcaseLabel>Ready</ShowcaseLabel>
      <Demo testId="forget-install-ready" status={READY} />
      <ShowcaseLabel>Two days after a forget</ShowcaseLabel>
      <Demo testId="forget-install-after-forget" status={AFTER_FORGET} />
      <ShowcaseLabel>
        Linked, while linked computers can’t be forgotten: the button is off
      </ShowcaseLabel>
      <Demo testId="forget-install-linked-off" status={LINKED_OFF} />
      <ShowcaseLabel>Linked to an account, once they can</ShowcaseLabel>
      <Demo testId="forget-install-linked" status={LINKED} />
      <ShowcaseLabel>Linked, two days after a forget</ShowcaseLabel>
      <Demo
        testId="forget-install-linked-after-forget"
        status={LINKED_AFTER_FORGET}
        result={NOT_TIED}
      />
      <ShowcaseLabel>A link waiting for approval: the button is off</ShowcaseLabel>
      <Demo testId="forget-install-linking" status={LINKING} />
      <ShowcaseLabel>Linked once, not now: the button is off</ShowcaseLabel>
      <Demo testId="forget-install-was-linked" status={WAS_LINKED} />
      <ShowcaseLabel>Linked, but the account has no record of the id</ShowcaseLabel>
      <Demo testId="forget-install-not-linked" status={LINKED} result={NOT_LINKED} />
      <ShowcaseLabel>The same, with account linking of usage data off</ShowcaseLabel>
      <Demo testId="forget-install-sharing-off" status={LINKED} result={SHARING_OFF} />
      <ShowcaseLabel>Linked, but the account refuses this computer’s key</ShowcaseLabel>
      <Demo testId="forget-install-refused" status={LINKED} result={REFUSED} />
      <ShowcaseLabel>Linked: asked too often</ShowcaseLabel>
      <Demo testId="forget-install-too-many" status={LINKED} result={TOO_MANY} />
      <ShowcaseLabel>Linked: not available yet</ShowcaseLabel>
      <Demo testId="forget-install-linked-not-yet" status={LINKED} result={NOT_YET} />
      <ShowcaseLabel>Linked: no usable answer</ShowcaseLabel>
      <Demo testId="forget-install-linked-offline" status={LINKED} result={OFFLINE} />
      <ShowcaseLabel>Offline: the dialog keeps the error</ShowcaseLabel>
      <Demo testId="forget-install-offline" status={READY} result={OFFLINE} />
      <ShowcaseLabel>dorkos.ai can’t forget right now: nothing changes</ShowcaseLabel>
      <Demo testId="forget-install-not-yet" status={READY} result={NOT_YET} />
    </PlaygroundSection>
  );
}

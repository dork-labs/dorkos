import { useQuery } from '@tanstack/react-query';
import { useMemoryProviderStatus } from '@/layers/entities/memory-provider-status';
import { useTransport } from '@/layers/shared/model';
import { useDeadSignins, useSigninsEndedByKey } from '@/layers/entities/notifications';

import { MemoryProviderBenchedBanner } from '../ui/MemoryProviderBenchedBanner';
import { RuntimeSigninBanner } from '../ui/RuntimeSigninBanner';
import { SHELL_CHECK_STATUS_KEY, ShellCheckBanner } from '../ui/ShellCheckBanner';
import { BANNER_PRIORITY, type BannerDescriptor } from './banner-descriptor';
import { useSigninRecoveryToast } from './use-signin-recovery-toast';

/**
 * Memory-provider-benched descriptor — warning severity, eligible whenever the
 * backend actually serving agent memory (`activeId`) is not the one
 * `memory.provider` names (`configuredId`), per `services/memory/registry.ts`.
 *
 * Gated on `configuredId !== activeId`, deliberately NOT on `status.benched`
 * alone: a benched backend is one cause of the mismatch, but the likelier one
 * in practice — a typo'd id, or a backend module that never called
 * `registerMemoryProvider` — leaves nothing for the registry to bench either,
 * so `benched` stays `false` while the configured backend still never serves a
 * single call. Gating on the mismatch instead catches both; the banner's own
 * `benched` prop still carries which one this is, so the copy can say so.
 *
 * Warning rather than info in both cases: this is something an operator did
 * not choose.
 */
function useMemoryProviderBenchedDescriptor(): BannerDescriptor | null {
  const status = useMemoryProviderStatus();
  if (!status || status.configuredId === status.activeId) return null;
  return {
    id: 'memory-provider-benched',
    variant: 'warning',
    priority: BANNER_PRIORITY.warning,
    render: () => (
      <MemoryProviderBenchedBanner configuredId={status.configuredId} benched={status.benched} />
    ),
  };
}

/**
 * Runtime-sign-in descriptor — critical severity, eligible while any runtime's
 * newest `signin.required` row is not a `cleared` one.
 *
 * Critical, and the only descriptor here that is: nothing on that runtime runs
 * at all — not a scheduled task at 3am, not a room reply, not an agent-to-agent
 * delivery — and unlike a benched memory backend there is no degraded path
 * carrying on behind it. It is also the one condition on this list that a person
 * can end, from the button the banner draws.
 *
 * Read from the Inbox rather than from a runtime-health endpoint because the
 * Inbox row IS the record: `signin.required` is `standing-recorded`, so the
 * server writes a row at the raise edge and another at the recovery, and the
 * memory-held watch behind them does not survive a restart. See
 * {@link useDeadSignins} for why the test is `outcome`, never unread.
 */
function useRuntimeSigninDescriptor(): BannerDescriptor | null {
  const runtimes = useDeadSignins();
  const endedByKey = useSigninsEndedByKey();
  // The same rows say when an account is back: a toast names who picked up (DOR-3115).
  useSigninRecoveryToast(runtimes, endedByKey);
  if (runtimes.length === 0) return null;
  return {
    id: 'runtime-signin',
    variant: 'critical',
    priority: BANNER_PRIORITY.critical,
    render: () => <RuntimeSigninBanner runtimes={runtimes} />,
  };
}

/**
 * The shell check descriptor (DOR-3300). Critical while DorkOS can't check agents' shell commands
 * for protected files, and warning while a person has chosen to go on without it. Polled, gently:
 * the choice has to stay on screen in every window, and nothing else says when it starts or ends.
 */
function useShellCheckDescriptor(): BannerDescriptor | null {
  const transport = useTransport();
  const { data: status } = useQuery({
    queryKey: [...SHELL_CHECK_STATUS_KEY],
    queryFn: () => transport.getShellCheckStatus(),
    refetchInterval: 30_000,
  });
  if (!status || (!status.down && !status.continuing)) return null;
  return {
    id: 'shell-check',
    variant: status.continuing ? 'warning' : 'critical',
    priority: status.continuing ? BANNER_PRIORITY.warning : BANNER_PRIORITY.critical,
    render: () => <ShellCheckBanner status={status} />,
  };
}

/**
 * Collects every eligible app banner for the current app state. The slot ranks
 * the result and shows the highest-priority one. Add a banner by writing a
 * descriptor hook and appending its result here — no other wiring is required.
 *
 * ## The bypass banner that used to live here
 *
 * A session running with every permission bypassed raised a standing app-wide
 * banner. It is gone (spec `trust-dial`, decision 3A): it said the same thing the
 * status strip already says, in a second voice, about a session the person was
 * sitting in front of — and two alarms for one fact teach people to read neither.
 * The signal now lives where the setting does: the strip's word and tint, and the
 * per-row glyph in the session list.
 *
 * ## The unattended-autonomy banner that used to live here
 *
 * A standing info banner named every live binding and scheduled task set to run
 * at full power. It is gone too: agents are trusted by default (ADR
 * 261006-225605), so full power is the expected state, and a banner over the
 * expected state is one people learn to stop reading.
 *
 * ## The telemetry banner that used to live here
 *
 * The first-run telemetry invitation was a neutral banner in this slot. It is
 * now a one-time modal on the moments rail (`widgets/moments`, spec
 * `full-power-defaults` D5): it asks a yes/no question, and this slot is for
 * standing conditions, not questions — so it sat above every route for as long
 * as the user kept not answering it. Nothing about the question or what it
 * writes changed; only where it is asked.
 *
 * @param sessionId - The active session id, or null when none is selected.
 */
export function useAppBanners(_sessionId: string | null): BannerDescriptor[] {
  const memoryProviderBenched = useMemoryProviderBenchedDescriptor();
  const runtimeSignin = useRuntimeSigninDescriptor();
  const shellCheck = useShellCheckDescriptor();
  return [memoryProviderBenched, runtimeSignin, shellCheck].filter(
    (d): d is BannerDescriptor => d !== null
  );
}

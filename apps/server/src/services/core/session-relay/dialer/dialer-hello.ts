/**
 * What the computer's relay dialer names in its `hello` (spec
 * `space-computer-contract` §4.1): everything its servers serve, read from
 * the dialer's deps; and what each proved connection's link is handed. Kept
 * apart from `relay-dialer.ts` so that file does not grow.
 *
 * @module services/core/session-relay/dialer/dialer-hello
 */
import type { ComputerRole } from '@dorkos/shared/wire/link';
import { helloFeatures, type HubFeatureLinkOptions } from '../wire-clients/hub-features.js';
import type { RelayDialerDeps } from './relay-dialer-types.js';

/**
 * The features one dial names: its server's, and on an agent-computer pin its
 * reads (W8), its agents' copies (W11), its rules copies (W10), its runner
 * leases (W18), its kit (W13), the reports it sends (W14) and its status.
 *
 * @param deps - The dialer's deps.
 * @param role - What the pin says the computer was linked as.
 */
export function dialerHelloFeatures(
  deps: Pick<
    RelayDialerDeps,
    'server' | 'report' | 'reads' | 'agents' | 'rules' | 'turns' | 'kit' | 'outbox' | 'leases'
  >,
  role: ComputerRole
): string[] {
  const reads = deps.reads?.features() ?? [];
  const agents = deps.agents?.features() ?? [];
  // The rules copy, the turn start that follows it and the lease both need (W10, W15, W18).
  const rules = [deps.rules, deps.turns, deps.leases].flatMap((store) => store?.features() ?? []);
  const kit = deps.kit?.features() ?? [];
  const sent = [...kit, ...(deps.outbox?.features() ?? [])];
  return helloFeatures(deps.server.features(), role, deps.report, reads, agents, rules, sent);
}

/**
 * What one proved connection's link is handed: how it sends, what it
 * reports, where renewals go, its runner leases (W18), the kit, and the outbox that drains once the
 * home answered the first status (W14).
 *
 * @param deps - The dialer's deps.
 * @param send - Seal and send one inner frame's text on this connection.
 * @param keep - Told each time the home answers a status.
 */
export function dialerLinkOptions(
  deps: Pick<RelayDialerDeps, 'report' | 'rules' | 'leases' | 'kit' | 'outbox'>,
  send: (text: string) => boolean,
  keep: { accepted(): void }
): HubFeatureLinkOptions {
  return {
    send,
    report: deps.report?.() ?? null,
    onAccepted: () => keep.accepted(),
    onRenewals: (renewals) => deps.rules?.renew(renewals),
    leases: deps.leases ?? null,
    kit: deps.kit ?? null,
    outbox: deps.outbox ?? null,
  };
}

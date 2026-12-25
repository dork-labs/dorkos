/**
 * What the computer's relay dialer names in its `hello` (spec
 * `space-computer-contract` §4.1): everything its servers serve, read from
 * the dialer's deps. Kept apart from `relay-dialer.ts` so that file does not
 * grow.
 *
 * @module services/core/session-relay/dialer/dialer-hello
 */
import type { ComputerRole } from '@dorkos/shared/wire/link';
import { helloFeatures } from '../wire-clients/hub-features.js';
import type { RelayDialerDeps } from './relay-dialer-types.js';

/**
 * The features one dial names: its server's, and on an agent-computer pin its
 * reads (W8), its agents' copies (W11), its rules copies (W10), its runner
 * leases (W18), its kit (W13) and what it reports.
 *
 * @param deps - The dialer's deps.
 * @param role - What the pin says the computer was linked as.
 */
export function dialerHelloFeatures(
  deps: Pick<
    RelayDialerDeps,
    'server' | 'report' | 'reads' | 'agents' | 'rules' | 'turns' | 'kit' | 'leases'
  >,
  role: ComputerRole
): string[] {
  const reads = deps.reads?.features() ?? [];
  const agents = deps.agents?.features() ?? [];
  // The rules copy, the turn start that follows it and the lease both need (W10, W15, W18).
  const rules = [deps.rules, deps.turns, deps.leases].flatMap((store) => store?.features() ?? []);
  const kit = deps.kit?.features() ?? [];
  return helloFeatures(deps.server.features(), role, deps.report, reads, agents, rules, kit);
}

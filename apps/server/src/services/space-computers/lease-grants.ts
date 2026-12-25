/**
 * Which runner leases this home grants a computer (spec
 * `space-computer-contract` §9, step W18): one for each agent placed on it
 * that is not leaving it, asked for by each status its live connection sends.
 *
 * - **From the home's own record only.** The placements, the open moves and
 *   the computer's linked record decide; nothing the computer says about its
 *   leases is read.
 * - **At most {@link RUNNER_LEASE_MAX_AGENTS}.** `agents.place` refuses one
 *   more, so agents past the cap only ever come from an older record: they get
 *   no lease, the longest placed first, and the count is told as a fault.
 * - **Written before it leaves.** The placement keeps that a lease is out and
 *   which boot has it, before the answer that grants it goes, so a home that
 *   restarts right after knows to wait. A write that fails grants nothing.
 *
 * @module services/space-computers/lease-grants
 */
import { RUNNER_LEASE_MAX_AGENTS, type RunnerLeaseGrant } from '@dorkos/shared/wire/status';
import type { HomeRunnerLeases } from '../core/hub-relay/runner-lease/home-runner-leases.js';
import type { PlacementSync } from './placement-sync.js';

/** What the grants read and write. */
export interface LeaseGrantPorts {
  readonly placements: Pick<PlacementSync, 'placedOn' | 'leaseGranted'>;
  readonly leases: Pick<HomeRunnerLeases, 'mayGrant' | 'grant'>;
  /** Whether this home lets agents run on other computers now. */
  readonly enabled: () => boolean;
  /** The linked record a channel names, or `null`. */
  readonly hostOf: (computerId: string) => string | null;
  /** Whether an open move is taking the agent off this computer. */
  readonly leaving: (agentId: string, hostId: string) => boolean;
  /** Agents past the cap got no lease on this computer. */
  readonly overCap: (hostId: string, count: number) => void;
  /** The wall clock, for what is written; `Date.now` by default. */
  readonly wall?: () => number;
}

/** Decides and records the leases each status answer carries. */
export class LeaseGrants {
  /**
   * Build the grants over their ports.
   *
   * @param ports - See {@link LeaseGrantPorts}.
   */
  constructor(private readonly ports: LeaseGrantPorts) {}

  /**
   * The leases for one status of a computer's live connection.
   *
   * @param computerId - The computer's channel id.
   * @param bootId - The boot the status named.
   */
  grantsFor(computerId: string, bootId: string): RunnerLeaseGrant[] {
    const { ports } = this;
    if (!ports.enabled()) return [];
    const hostId = ports.hostOf(computerId);
    if (hostId === null) return [];
    const staying = ports.placements
      .placedOn(hostId)
      .filter(({ agentId }) => !ports.leaving(agentId, hostId));
    if (staying.length > RUNNER_LEASE_MAX_AGENTS) {
      ports.overCap(hostId, staying.length - RUNNER_LEASE_MAX_AGENTS);
    }
    const agentIds = staying
      .slice(0, RUNNER_LEASE_MAX_AGENTS)
      .map(({ agentId }) => agentId)
      .filter((agentId) => ports.leases.mayGrant(hostId, agentId, bootId));
    if (agentIds.length === 0) return [];
    ports.placements.leaseGranted(hostId, agentIds, bootId, (ports.wall ?? Date.now)());
    return agentIds.flatMap((agentId) => {
      const lifeMs = ports.leases.grant(hostId, agentId, bootId);
      return lifeMs === null ? [] : [{ agentId, lifeMs }];
    });
  }
}

/**
 * What this home knows of its agent computers beyond each connection (spec
 * `space-computer-contract` §4.4, §4.5, §4.8 and §5.9, step W7, DOR-5288):
 * which connection is live, the calls each computer has running, its
 * presence, and its latest report. One per home; the connections share it, so
 * a computer that redials meets the same counts.
 *
 * **A status** ({@link HomeComputers.takeStatus}) is a report and nothing else.
 * On a connection that agreed `computer.status.runs` the first one names the
 * computer's boot and decides whether the connection becomes live (the
 * registry's `claim`); a missing or changed `bootId`, or a second copy while
 * the first is heard, is refused with one fixed answer and the connection
 * closes. Only the live connection's statuses renew presence, and each is
 * applied once. A refused status touches nothing on the record but the one
 * event its run of refusals writes.
 *
 * The computer record is written only through {@link ComputerRecordPort},
 * which startup gives from the record's own domain.
 *
 * @module services/core/hub-relay/computer-status/home-computers
 */
import { createHash } from 'node:crypto';
import type { RelayError } from '@dorkos/shared/session-relay';
import { wireFeatureRefusal } from '@dorkos/shared/wire/features';
import {
  COMPUTER_STATUS_MAX_RENEWALS,
  RUNNER_LEASE_FEATURE,
  type ComputerStatusAnswer,
  type ComputerStatusCall,
  type ComputerStatusRefusals,
  type RunnerLeaseEnded,
  type RunnerLeaseGrant,
} from '@dorkos/shared/wire/status';
import type { SignedRulesCopy } from '@dorkos/shared/wire/rules';
import { AGENT_ID_PATTERN } from '@dorkos/shared/dork-ref';
import { logger } from '../../../../lib/logger.js';
import type { HubComputerConnection } from '../computer-connection.js';
import { HubRelayRegistry, hubRelayRegistry, type ChannelEnd } from '../hub-relay-registry.js';
import { ComputerCalls } from './computer-calls.js';
import { ComputerPresence, type HomeClock } from './computer-presence.js';
import { ComputerReports } from './computer-reports.js';

/** How the home writes what it learns to a computer's record. Each never throws. */
export interface ComputerRecordPort {
  /** The computer was last present at `at` (ISO 8601). */
  seen(computerId: string, at: string): void;
  /** Its connection became live with this hello. */
  hello(computerId: string, hello: ComputerHello): void;
  /** A second copy of it was refused: the first of a run of refusals. */
  duplicate(computerId: string): void;
  /**
   * It reported a run of refusals from an address it took for its home (W6):
   * a count and a time, kept as one event.
   */
  refused(computerId: string, run: ComputerStatusRefusals): void;
  /** It reported work it stopped because a runner lease ended there (W18). */
  leaseEnded(computerId: string, ended: readonly RunnerLeaseEnded[]): void;
}

/** What a computer's signed `hello` said about it. */
export interface ComputerHello {
  readonly features: readonly string[];
  readonly appVersion: string;
}

/** What a status needs from the connection's link. */
export interface StatusLink {
  /** Whether both sides agreed `computer.status.runs`. */
  readonly reportsRuns: boolean;
  /** Whether both sides agreed `computer.status.refusals` (W6). */
  readonly reportsRefusals: boolean;
  /** The boot its first status named; `null` before one. */
  bootId: string | null;
  /** The digest of the boot key its first status named; `null` before one. */
  bootKeyDigest: string | null;
  /** When its last accepted status arrived, on the steady clock; `null` before one. */
  statusAt: number | null;
  /** What its hello said. */
  readonly hello: ComputerHello;
  /** The features both sides agreed. */
  readonly agreed: readonly string[];
}

/** A boot key's digest: the home keeps this, never the key. */
const digestOf = (bootKey: string): string =>
  createHash('sha256').update(bootKey, 'utf8').digest('base64url');

/** What to do with one status. */
export type StatusOutcome =
  /** Answer it with this body. */
  | { kind: 'answer'; body: ComputerStatusAnswer }
  /** Refuse it with `COMPUTER_STATUS_REFUSED`, then close the connection. */
  | { kind: 'refused' }
  /** Refuse it as a call outside the agreement: counted, and the connection stays. */
  | { kind: 'protocol'; error: RelayError };

/** The clocks a home runs on. */
const LIVE_CLOCK: HomeClock = { steady: () => performance.now(), wall: () => Date.now() };

/** This home's agent computers. */
export class HomeComputers<C extends ChannelEnd = ChannelEnd> {
  /** Each computer's running calls and refusals. */
  readonly calls: ComputerCalls;
  /** Each computer's presence lease. */
  readonly presence: ComputerPresence;
  /** Each computer's latest report. */
  readonly reports: ComputerReports;
  private record: ComputerRecordPort | null = null;
  private renewals: ((computerId: string) => SignedRulesCopy[]) | null = null;
  private leases: ((computerId: string, bootId: string) => RunnerLeaseGrant[]) | null = null;
  private readonly reportListeners = new Set<(computerId: string) => void>();

  /**
   * Build a home's view over its registry.
   *
   * @param registry - Its live and pending connections.
   * @param clock - Its clocks; the live ones by default.
   */
  constructor(
    readonly registry: HubRelayRegistry<C>,
    readonly clock: HomeClock = LIVE_CLOCK
  ) {
    this.calls = new ComputerCalls(() => clock.steady());
    this.presence = new ComputerPresence(clock, (id, at) =>
      this.toRecord((port) => port.seen(id, at))
    );
    this.reports = new ComputerReports();
    registry.onDuplicate((id) => this.toRecord((port) => port.duplicate(id)));
    registry.readHeardFrom((id) => this.present(id));
    // An unlinked computer's calls end with it (W12).
    registry.onDrop((id) => this.calls.endAll(id));
  }

  /**
   * Give the home its record writer. Startup calls it once; `null` withdraws it.
   *
   * @param port - The writer.
   */
  setRecord(port: ComputerRecordPort | null): void {
    this.record = port;
  }

  /**
   * Give the home its rules renewals (W10: `HomeRules.renewalsFor`). Each
   * status answer on a connection that agreed `rules.copy` carries them while
   * the computer is present. `null` withdraws it.
   *
   * @param source - The renewals for one computer, at most 24.
   */
  setRenewals(source: ((computerId: string) => SignedRulesCopy[]) | null): void {
    this.renewals = source;
  }

  /**
   * Give the home its runner leases (W18: `LeaseGrants.grantsFor`). Each
   * status of a live connection that agreed `runner.lease` asks it, and the
   * answer carries what it grants. `null` withdraws it.
   *
   * @param source - The leases for one computer's boot.
   */
  setLeases(source: ((computerId: string, bootId: string) => RunnerLeaseGrant[]) | null): void {
    this.leases = source;
  }

  /**
   * Be told each time a computer's report is applied (step W8: the forwarding
   * runtimes are made from the runtimes it names). A throw is logged.
   *
   * @param listener - Called with the computer's channel id.
   * @returns Stop listening.
   */
  onReport(listener: (computerId: string) => void): () => void {
    this.reportListeners.add(listener);
    return () => this.reportListeners.delete(listener);
  }

  /**
   * Whether the computer is present, which is also whether its live
   * connection is heard: while its live connection does not report runs (an
   * older computer, or one rolled back to one), while that connection is up;
   * otherwise while its lease holds.
   *
   * @param computerId - The computer's channel id.
   */
  present(computerId: string): boolean {
    return (
      this.registry.connectedWithoutReports(computerId) ||
      this.presence.present(computerId) === true
    );
  }

  /**
   * Take one status from a connection.
   *
   * @param end - The connection it came on.
   * @param link - That connection's link.
   * @param statusId - The call's id.
   * @param call - The status.
   */
  takeStatus(end: C, link: StatusLink, statusId: string, call: ComputerStatusCall): StatusOutcome {
    const { computerId } = end;
    // A field under a feature the two did not agree is outside the agreement.
    if (call.refusals && !link.reportsRefusals) {
      return { kind: 'protocol', error: wireFeatureRefusal('computer.status.refusals') };
    }
    if (call.leases && !link.agreed.includes(RUNNER_LEASE_FEATURE)) {
      return { kind: 'protocol', error: wireFeatureRefusal(RUNNER_LEASE_FEATURE) };
    }
    if (!link.reportsRuns) {
      return call.runs
        ? { kind: 'protocol', error: wireFeatureRefusal('computer.status.runs') }
        : { kind: 'answer', body: { ok: true } };
    }
    const runs = call.runs;
    if (!runs || !AGENT_ID_PATTERN.test(statusId)) return { kind: 'refused' };
    const { bootKey, ...report } = runs;
    const bootKeyDigest = digestOf(bootKey);
    if (link.bootId === null) {
      const boot = { bootId: runs.bootId, bootKeyDigest };
      if (this.registry.claim(end, boot) === 'refused') return { kind: 'refused' };
      link.bootId = runs.bootId;
      link.bootKeyDigest = bootKeyDigest;
      // A new boot is live: an earlier boot's calls can never be answered to it (W12).
      this.calls.endEarlierBoots(computerId, runs.bootId);
      this.toRecord((port) => port.hello(computerId, link.hello));
    } else if (link.bootId !== runs.bootId || link.bootKeyDigest !== bootKeyDigest) {
      return { kind: 'refused' };
    }
    if (!this.registry.isLive(end)) return { kind: 'refused' };
    link.statusAt = this.clock.steady();
    this.presence.renew(computerId);
    const applied = this.reports.apply(computerId, statusId, report, call.leases);
    // Once per status: a repeat after a drop writes no second event.
    const refusals = call.refusals;
    if (applied && refusals) this.toRecord((port) => port.refused(computerId, refusals));
    const ended = call.leases?.ended ?? [];
    if (applied && ended.length > 0) this.toRecord((port) => port.leaseEnded(computerId, ended));
    // The leases first: a copy signed for this status, here or by a listener, is bound by them.
    const leases = this.leasesFor(computerId, runs.bootId, link);
    if (applied) this.toListeners(computerId);
    const renewals = this.renewalsFor(computerId, link);
    return {
      kind: 'answer',
      body: {
        ok: true,
        earlierCalls: this.calls.earlier(computerId, end),
        ...(renewals.length > 0 ? { renewals } : {}),
        ...(leases.length > 0 ? { leases } : {}),
      },
    };
  }

  /**
   * The runner leases a status answer grants: only under `runner.lease`. Only
   * a live connection's status gets here. A failure grants nothing.
   */
  private leasesFor(computerId: string, bootId: string, link: StatusLink): RunnerLeaseGrant[] {
    if (!this.leases || !link.agreed.includes(RUNNER_LEASE_FEATURE)) return [];
    try {
      return this.leases(computerId, bootId);
    } catch (error) {
      logger.warn('[HubRelay] Could not grant runner leases', { error: (error as Error).name });
      return [];
    }
  }

  /**
   * The renewals a status answer carries: only under `rules.copy`. Only a live
   * connection's status gets here, and each copy lives no longer than its
   * agent's runner lease there (`rules-signer.ts`).
   */
  private renewalsFor(computerId: string, link: StatusLink): SignedRulesCopy[] {
    if (!this.renewals || !link.agreed.includes('rules.copy')) return [];
    try {
      return this.renewals(computerId).slice(0, COMPUTER_STATUS_MAX_RENEWALS);
    } catch (error) {
      logger.warn('[HubRelay] Could not renew rules copies', { error: (error as Error).name });
      return [];
    }
  }

  /** Tell each listener a report was applied; a listener's throw is logged. */
  private toListeners(computerId: string): void {
    for (const listener of this.reportListeners) {
      try {
        listener(computerId);
      } catch (error) {
        logger.warn('[HubRelay] A report listener threw', { error: (error as Error).name });
      }
    }
  }

  /** Write to the record, if there is a writer; a writer's throw is logged. */
  private toRecord(write: (port: ComputerRecordPort) => void): void {
    if (!this.record) return;
    try {
      write(this.record);
    } catch (error) {
      logger.warn('[HubRelay] Could not write a computer record', {
        error: (error as Error).name,
      });
    }
  }
}

/** This home's agent computers, over its one registry. */
export const homeComputers = new HomeComputers<HubComputerConnection>(hubRelayRegistry);

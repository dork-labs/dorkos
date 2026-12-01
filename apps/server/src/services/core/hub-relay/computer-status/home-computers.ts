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
import type { RelayError } from '@dorkos/shared/session-relay';
import { wireFeatureRefusal } from '@dorkos/shared/wire/features';
import type { ComputerStatusAnswer, ComputerStatusCall } from '@dorkos/shared/wire/status';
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
  /** The boot its first status named; `null` before one. */
  bootId: string | null;
  /** What its hello said. */
  readonly hello: ComputerHello;
}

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
   * Whether the computer is present: its lease holds, or, for a computer that
   * reports no runs, its connection is up.
   *
   * @param computerId - The computer's channel id.
   */
  present(computerId: string): boolean {
    return this.presence.present(computerId) ?? this.registry.connectedWithoutReports(computerId);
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
    if (!link.reportsRuns) {
      return call.runs
        ? { kind: 'protocol', error: wireFeatureRefusal('computer.status.runs') }
        : { kind: 'answer', body: { ok: true } };
    }
    const runs = call.runs;
    if (!runs || !AGENT_ID_PATTERN.test(statusId)) return { kind: 'refused' };
    if (link.bootId === null) {
      if (this.registry.claim(end, runs.bootId) === 'refused') return { kind: 'refused' };
      link.bootId = runs.bootId;
      this.toRecord((port) => port.hello(computerId, link.hello));
    } else if (link.bootId !== runs.bootId) {
      return { kind: 'refused' };
    }
    if (!this.registry.isLive(end)) return { kind: 'refused' };
    this.presence.renew(computerId);
    this.reports.apply(computerId, statusId, runs);
    return {
      kind: 'answer',
      body: { ok: true, earlierCalls: this.calls.earlier(computerId, end) },
    };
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

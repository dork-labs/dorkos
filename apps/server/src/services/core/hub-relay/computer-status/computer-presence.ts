/**
 * Presence as a lease (spec `space-computer-contract` §4.5, step W7, DOR-5288).
 *
 * An agent computer that reports its runs is **present** while its lease
 * holds. The lease is granted when its connection is made the live one and
 * renewed by every status that live connection sends; it lasts
 * `COMPUTER_PRESENCE_LEASE_MS`, measured on the home's steady clock from when
 * the status arrived, so a clock that jumps on either side moves nothing.
 * Once it lapses the computer is away. A status from any other connection (a
 * second copy, one not yet made live) renews nothing.
 *
 * `lastSeenAt` on the computer record is written at most once a minute while
 * the computer is present, and once more when the lease lapses, with the
 * exact time it was last heard, so the record always ends on that time.
 *
 * @module services/core/hub-relay/computer-status/computer-presence
 */
import { COMPUTER_PRESENCE_LEASE_MS } from '@dorkos/shared/wire/status';

/** The least time between two writes of one computer's `lastSeenAt` while it is present. */
export const LAST_SEEN_WRITE_EVERY_MS = 60_000;

/** The home's two clocks: a steady one for leases, the wall clock for what is written. */
export interface HomeClock {
  /** A steady clock, in milliseconds, that never jumps. */
  steady(): number;
  /** The wall clock, in milliseconds since the epoch. */
  wall(): number;
}

interface Lease {
  /** When it lapses, on the steady clock. */
  endsAt: number;
  /** When the computer was last heard, on the wall clock. */
  heardAt: number;
  /** The `lastSeenAt` last written, on the wall clock; `null` before the first. */
  writtenAt: number | null;
  timer: ReturnType<typeof setTimeout> | null;
}

/** Every agent computer's presence lease, as this home holds them. */
export class ComputerPresence {
  private readonly leases = new Map<string, Lease>();

  /**
   * Hold the clocks and the writer.
   *
   * @param clock - The home's clocks.
   * @param writeSeen - Write a computer's `lastSeenAt`, as an ISO 8601 time.
   */
  constructor(
    private readonly clock: HomeClock,
    private readonly writeSeen: (computerId: string, at: string) => void
  ) {}

  /**
   * Grant or renew a computer's lease: it was heard now, on its live connection.
   *
   * @param computerId - The computer.
   */
  renew(computerId: string): void {
    const now = this.clock.wall();
    const lease = this.leases.get(computerId) ?? {
      endsAt: 0,
      heardAt: now,
      writtenAt: null,
      timer: null,
    };
    lease.endsAt = this.clock.steady() + COMPUTER_PRESENCE_LEASE_MS;
    lease.heardAt = now;
    if (lease.writtenAt === null || now - lease.writtenAt >= LAST_SEEN_WRITE_EVERY_MS) {
      this.write(computerId, lease);
    }
    if (lease.timer) clearTimeout(lease.timer);
    lease.timer = setTimeout(() => this.lapsed(computerId), COMPUTER_PRESENCE_LEASE_MS);
    (lease.timer as { unref?: () => void }).unref?.();
    this.leases.set(computerId, lease);
  }

  /**
   * Whether the computer's lease holds now; `null` when it has never had one
   * (a computer that does not report its runs).
   *
   * @param computerId - The computer.
   */
  present(computerId: string): boolean | null {
    const lease = this.leases.get(computerId);
    return lease ? this.clock.steady() < lease.endsAt : null;
  }

  /**
   * When the computer was last heard, as an ISO 8601 time, or `null` when this
   * home has not heard it since it started.
   *
   * @param computerId - The computer.
   */
  lastHeardAt(computerId: string): string | null {
    const lease = this.leases.get(computerId);
    return lease ? new Date(lease.heardAt).toISOString() : null;
  }

  /** Stop every lapse timer. At shutdown, and between tests. */
  stop(): void {
    for (const lease of this.leases.values()) if (lease.timer) clearTimeout(lease.timer);
  }

  /** The lease ran out: the record ends on the exact time the computer was last heard. */
  private lapsed(computerId: string): void {
    const lease = this.leases.get(computerId);
    if (!lease) return;
    lease.timer = null;
    if (lease.writtenAt !== lease.heardAt) this.write(computerId, lease);
  }

  private write(computerId: string, lease: Lease): void {
    lease.writtenAt = lease.heardAt;
    this.writeSeen(computerId, new Date(lease.heardAt).toISOString());
  }
}

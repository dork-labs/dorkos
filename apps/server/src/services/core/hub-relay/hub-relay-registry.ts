/**
 * Which computers have a live relay connection to this home, so the relayed
 * chat view (part 2b) and the agent-computer path can find one by id.
 *
 * One live connection per computer (spec `space-computer-contract` §4.4). A
 * new dial is never live until it has proved itself. Until then it waits in
 * `pending`: up to {@link HUB_RELAY_MAX_PENDING_DIALS} unproved dials per
 * computer, the oldest closed beyond that.
 *
 * **An agent computer that reports its runs** (`computer.status.runs`) stays
 * waiting after its proof until its first status names its boot, at most
 * {@link HUB_RELAY_AWAIT_STATUS_MS}. A waiting dial is never closed to make
 * room for an unproved one. Its first status ({@link HubRelayRegistry.claim})
 * makes it live when the computer has no live connection, or its live one is
 * no longer heard. While the live one is heard, the dial takes over only as a
 * reconnect: the live one reports runs and names the same boot and the same
 * boot key. Otherwise it is a second copy: refused, and the live one stays.
 * Same-boot takeovers that repeat while each live one was reporting are a
 * second copy too, from the {@link HUB_RELAY_FLAP_LIMIT}th in
 * {@link HUB_RELAY_FLAP_WINDOW_MS}.
 *
 * **A dial that does not report runs** takes today's rule (it replaces the
 * live one) unless the live one reports runs and is heard; then it is refused
 * the same way.
 *
 * "Heard" is one fact, read from the home's view of its computers: the
 * presence lease for a computer that reports its runs, the connection itself
 * for one that does not (`HomeComputers.present`).
 *
 * Each run of refusals for one computer is told once, ending when the
 * computer has no live connection.
 *
 * @module services/core/hub-relay/hub-relay-registry
 */
import { COMPUTER_STATUS_INTERVAL_MS } from '@dorkos/shared/wire/status';
import { logger } from '../../../lib/logger.js';
import type { HubComputerConnection } from './computer-connection.js';

/** Most unproved dials one computer may have waiting at once. */
export const HUB_RELAY_MAX_PENDING_DIALS = 3;

/** Most proved dials one computer may have waiting for their first status at once. */
const HUB_RELAY_MAX_WAITING_DIALS = 3;

/**
 * How long a proved dial that reports its runs may wait for its first status.
 *
 * @internal Exported for testing.
 */
export const HUB_RELAY_AWAIT_STATUS_MS = 15_000;

/** The window same-boot takeovers are counted over. */
const HUB_RELAY_FLAP_WINDOW_MS = 5 * 60_000;

/** The same-boot takeover, in one window, that is refused as a second copy. */
const HUB_RELAY_FLAP_LIMIT = 3;

/** A live connection whose last status is this recent was still reporting when replaced. */
const REPORTING_WITHIN_MS = COMPUTER_STATUS_INTERVAL_MS + 5_000;

/** A listener for one kind of connection, which takes any narrower kind too. */
type ConnectionListener<C> = { listen(connection: C): void }['listen'];

/** One end of a computer's channel, as the registry holds it. */
export interface ChannelEnd {
  /** The computer's channel id. */
  readonly computerId: string;
  /** Whether it is open. */
  readonly connected: boolean;
  /** Close it. */
  close(code?: number): void;
  /** It became its computer's live one: start what a live connection is sent. */
  live?(): void;
}

/** What the registry reads from a connection's agent-computer link. */
export interface ChannelEndLink {
  /** Whether both sides agreed `computer.status.runs`. */
  readonly reportsRuns: boolean;
  /** The boot its first status named; `null` before one. */
  readonly bootId: string | null;
  /** The digest of the boot key its first status named; `null` before one. */
  readonly bootKeyDigest: string | null;
  /** When its last accepted status arrived, on the steady clock; `null` before one. */
  readonly statusAt: number | null;
}

/** The home's live and pending connections, by computer. */
export class HubRelayRegistry<C extends ChannelEnd = ChannelEnd> {
  private readonly live = new Map<string, C>();
  /** Each computer's unproved dials, oldest first. */
  private readonly pending = new Map<string, C[]>();
  /** Each computer's proved dials waiting for their first status, oldest first. */
  private readonly waiting = new Map<string, C[]>();
  private readonly timers = new Map<C, ReturnType<typeof setTimeout>>();
  private readonly links = new WeakMap<ChannelEnd, ChannelEndLink>();
  /** Computers in a run of refusals, each already told. */
  private readonly refusing = new Set<string>();
  /** When each computer's recent same-boot takeovers happened, on the steady clock. */
  private readonly takeovers = new Map<string, number[]>();
  private readonly promoted = new Set<ConnectionListener<C>>();
  private readonly duplicates = new Set<(computerId: string) => void>();
  private heardNow: (computerId: string) => boolean = () => true;
  private readonly dropped = new Set<(computerId: string) => void>();

  /**
   * Hold the clock.
   *
   * @param steady - A steady clock, in milliseconds.
   */
  constructor(private readonly steady: () => number) {}

  /**
   * Read "heard" from the home's view of its computers. Until set, a live
   * connection counts as heard.
   *
   * @param heard - Whether a computer's live connection is heard now.
   */
  readHeardFrom(heard: (computerId: string) => boolean): void {
    this.heardNow = heard;
  }

  /**
   * Be told when the home closes every connection a computer has ({@link drop}): it was
   * unlinked or linked again, or everyone was signed out. Its running calls end then (W12).
   *
   * @param listener - Called with the computer's id. A throw is logged.
   * @returns Stop listening.
   */
  onDrop(listener: (computerId: string) => void): () => void {
    this.dropped.add(listener);
    return () => void this.dropped.delete(listener);
  }

  /**
   * Be told each time a connection becomes its computer's live one.
   *
   * @param listener - Called with the newly live connection. A throw is logged.
   * @returns Stop listening.
   */
  onPromoted(listener: ConnectionListener<C>): () => void {
    this.promoted.add(listener);
    return () => {
      this.promoted.delete(listener);
    };
  }

  /**
   * Be told when a second copy of a computer is refused: once per run of
   * refusals, which ends when the computer has no live connection.
   *
   * @param listener - Called with the computer's id. A throw is logged.
   * @returns Stop listening.
   */
  onDuplicate(listener: (computerId: string) => void): () => void {
    this.duplicates.add(listener);
    return () => {
      this.duplicates.delete(listener);
    };
  }

  /**
   * Note a connection's agent-computer link, so the registry can read it.
   *
   * @param end - The connection.
   * @param link - Its link.
   */
  noteLink(end: ChannelEnd, link: ChannelEndLink): void {
    this.links.set(end, link);
  }

  /**
   * Note a dial that has not proved itself yet, closing the oldest unproved
   * one for the same computer once more than {@link HUB_RELAY_MAX_PENDING_DIALS}
   * wait. A dial already proved and waiting for its status is never among them.
   *
   * @param connection - The new connection, still in its handshake.
   */
  notePending(connection: C): void {
    this.push(this.pending, connection, HUB_RELAY_MAX_PENDING_DIALS);
  }

  /**
   * A connection proved itself. One that reports its runs waits for its first
   * status; any other becomes live now, unless a live one that reports its
   * runs is heard. Pass as the connection's `onOpen`.
   *
   * @param connection - The connection whose `finish` just verified.
   */
  proved(connection: C): void {
    this.unpend(connection);
    if (this.links.get(connection)?.reportsRuns) {
      this.push(this.waiting, connection, HUB_RELAY_MAX_WAITING_DIALS);
      const timer = setTimeout(() => {
        if (this.live.get(connection.computerId) !== connection) connection.close(1008);
      }, HUB_RELAY_AWAIT_STATUS_MS);
      (timer as { unref?: () => void }).unref?.();
      this.timers.set(connection, timer);
      return;
    }
    const live = this.heardLive(connection);
    if (live && this.links.get(live)?.reportsRuns) {
      this.refuse(connection);
      connection.close(1008);
      return;
    }
    this.makeLive(connection);
  }

  /**
   * A waiting connection's first status named this boot: make it live, or
   * say it is refused. A connection that is no longer waiting is refused.
   *
   * @param connection - The connection.
   * @param boot - The boot its status named, and its boot key's digest.
   * @returns `live`, or `refused`, after which the caller answers and closes it.
   */
  claim(connection: C, boot: { bootId: string; bootKeyDigest: string }): 'live' | 'refused' {
    if (!this.timers.has(connection)) return 'refused';
    const live = this.heardLive(connection);
    if (live) {
      const link = this.links.get(live);
      const sameBoot =
        link?.reportsRuns === true &&
        link.bootId === boot.bootId &&
        link.bootKeyDigest === boot.bootKeyDigest;
      if (!sameBoot || this.flapping(connection.computerId, link)) {
        this.refuse(connection);
        return 'refused';
      }
    }
    this.makeLive(connection);
    return 'live';
  }

  /**
   * Whether `connection` is its computer's live one.
   *
   * @param connection - The connection.
   */
  isLive(connection: ChannelEnd): boolean {
    return this.live.get(connection.computerId) === connection;
  }

  /**
   * Forget a connection that ended, unless it was already replaced. Pass as the
   * connection's `onClose`.
   *
   * @param connection - The connection that ended.
   */
  forget(connection: C): void {
    this.unpend(connection);
    if (this.live.get(connection.computerId) !== connection) return;
    this.live.delete(connection.computerId);
    this.refusing.delete(connection.computerId);
  }

  /**
   * The computer's live, proved connection, or `null` when it is not connected.
   *
   * @param computerId - The computer to look up.
   */
  connection(computerId: string): C | null {
    const connection = this.live.get(computerId);
    return connection?.connected ? connection : null;
  }

  /**
   * Whether the computer is connected on a live connection that does not
   * report its runs: an older computer, present while it is connected.
   *
   * @param computerId - The computer.
   */
  connectedWithoutReports(computerId: string): boolean {
    const connection = this.connection(computerId);
    return connection !== null && this.links.get(connection)?.reportsRuns !== true;
  }

  /**
   * Close every connection a computer has, live, waiting or pending. Called
   * when it is unlinked, and when the home shuts down.
   *
   * @param computerId - The computer to disconnect.
   */
  drop(computerId: string): void {
    for (const one of [
      ...(this.pending.get(computerId) ?? []),
      ...(this.waiting.get(computerId) ?? []),
    ]) {
      one.close(1000);
    }
    this.live.get(computerId)?.close(1000);
    for (const listener of [...this.dropped]) {
      try {
        listener(computerId);
      } catch (error) {
        logger.warn('[HubRelay] A drop listener threw', { error: (error as Error).name });
      }
    }
  }

  /** Close every relay connection this home holds. At shutdown. */
  closeAll(): void {
    for (const connection of [
      ...[...this.pending.values()].flat(),
      ...[...this.waiting.values()].flat(),
      ...this.live.values(),
    ]) {
      connection.close(1001);
    }
  }

  /** The computer's live connection other than `newcomer`, when it is heard; else `null`. */
  private heardLive(newcomer: C): C | null {
    const live = this.live.get(newcomer.computerId);
    if (!live || live === newcomer || !live.connected) return null;
    return this.heardNow(newcomer.computerId) ? live : null;
  }

  /**
   * Whether this same-boot takeover is one too many: the live one was still
   * reporting, and as many takeovers like it happened in the window already.
   */
  private flapping(computerId: string, live: ChannelEndLink | undefined): boolean {
    const now = this.steady();
    const reporting = live?.statusAt != null && now - live.statusAt < REPORTING_WITHIN_MS;
    if (!reporting) return false;
    const recent = (this.takeovers.get(computerId) ?? []).filter(
      (at) => now - at < HUB_RELAY_FLAP_WINDOW_MS
    );
    if (recent.length >= HUB_RELAY_FLAP_LIMIT - 1) {
      this.takeovers.set(computerId, recent);
      return true;
    }
    this.takeovers.set(computerId, [...recent, now]);
    return false;
  }

  /** Refuse a second copy: told once per run of refusals. */
  private refuse(connection: C): void {
    this.unpend(connection);
    const { computerId } = connection;
    if (this.refusing.has(computerId)) return;
    this.refusing.add(computerId);
    logger.warn('[HubRelay] A second copy of a computer was refused');
    for (const listener of this.duplicates) {
      try {
        listener(computerId);
      } catch (error) {
        logger.warn('[HubRelay] A duplicate listener threw', { error: (error as Error).name });
      }
    }
  }

  private makeLive(connection: C): void {
    this.unpend(connection);
    const older = this.live.get(connection.computerId);
    this.live.set(connection.computerId, connection);
    if (older && older !== connection) older.close(1000);
    connection.live?.();
    for (const listener of this.promoted) {
      try {
        listener(connection);
      } catch (error) {
        logger.warn('[HubRelay] A connection listener threw', { error: (error as Error).name });
      }
    }
  }

  /** Add a dial to one of a computer's lists, closing the oldest past `cap`. */
  private push(lists: Map<string, C[]>, connection: C, cap: number): void {
    const list = [...(lists.get(connection.computerId) ?? []), connection];
    const evicted = list.splice(0, Math.max(0, list.length - cap));
    lists.set(connection.computerId, list);
    for (const older of evicted) older.close(1000);
  }

  /** Take a connection out of its computer's pending and waiting lists, and stop its wait. */
  private unpend(connection: C): void {
    const timer = this.timers.get(connection);
    if (timer) clearTimeout(timer);
    this.timers.delete(connection);
    for (const lists of [this.pending, this.waiting]) {
      const list = lists.get(connection.computerId);
      if (!list) continue;
      const kept = list.filter((c) => c !== connection);
      if (kept.length > 0) lists.set(connection.computerId, kept);
      else lists.delete(connection.computerId);
    }
  }
}

/** This home's registry, which the relay endpoint fills. */
export const hubRelayRegistry = new HubRelayRegistry<HubComputerConnection>(() =>
  performance.now()
);

/**
 * Note a dial that has not proved itself yet. See {@link HubRelayRegistry.notePending}.
 *
 * @param connection - The new connection, still in its handshake.
 */
export function notePendingConnection(connection: HubComputerConnection): void {
  hubRelayRegistry.notePending(connection);
}

/**
 * A connection proved itself. Pass as the connection's `onOpen`. See
 * {@link HubRelayRegistry.proved}.
 *
 * @param connection - The connection whose `finish` just verified.
 */
export function promoteConnection(connection: HubComputerConnection): void {
  hubRelayRegistry.proved(connection);
}

/**
 * Forget a connection that ended. Pass as the connection's `onClose`.
 *
 * @param connection - The connection that ended.
 */
export function forgetConnection(connection: HubComputerConnection): void {
  hubRelayRegistry.forget(connection);
}

/**
 * Be told each time a connection becomes its computer's live one.
 *
 * @param listener - Called with the newly live connection. A throw is logged.
 * @returns Stop listening.
 */
export function onConnectionPromoted(
  listener: (connection: HubComputerConnection) => void
): () => void {
  return hubRelayRegistry.onPromoted(listener);
}

/**
 * The computer's live, proved connection, or `null` when it is not connected.
 *
 * @param computerId - The computer to look up.
 */
export function computerConnection(computerId: string): HubComputerConnection | null {
  return hubRelayRegistry.connection(computerId);
}

/**
 * Close every connection a computer has, live or pending. Called when it is
 * unlinked, and when the hub shuts down.
 *
 * @param computerId - The computer to disconnect.
 */
export function dropComputerConnection(computerId: string): void {
  hubRelayRegistry.drop(computerId);
}

/** Close every relay connection this hub holds. At shutdown. */
export function closeAllComputerConnections(): void {
  hubRelayRegistry.closeAll();
}

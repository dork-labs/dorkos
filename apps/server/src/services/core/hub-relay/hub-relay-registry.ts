/**
 * Which computers have a live relay connection to this home, so the relayed
 * chat view (part 2b) and the agent-computer path can find one by id.
 *
 * One live connection per computer (spec `space-computer-contract` §4.4). A
 * new dial is never live until it has proved itself, so a stolen relay secret
 * alone cannot knock the real computer off. Until then it waits in `pending`:
 * up to {@link HUB_RELAY_MAX_PENDING_DIALS} per computer at once, the oldest
 * closed beyond that, so someone looping dials with a stolen secret holds only
 * a few sockets open.
 *
 * **An agent computer that reports its runs** (`computer.status.runs`) stays
 * pending after its proof until its first status names its boot, at most
 * {@link HUB_RELAY_AWAIT_STATUS_MS}. Then ({@link HubRelayRegistry.claim}) it
 * becomes the live one when there is none, when the live one does not report
 * its runs, when the live one names the same boot (a reconnect), or when the
 * live one has been silent for the presence lease. Otherwise a second copy of
 * the computer dialled while the first is heard: it is refused, and the live
 * one stays. A copy that reports no runs is refused the same way while a live
 * one that does is heard (a cloned disk cannot take over by leaving the
 * feature out). The same boot is detection only, never a guard: a boot id is
 * not secret.
 *
 * Each run of refusals for one computer is told once, ending when the
 * computer has no live connection.
 *
 * @module services/core/hub-relay/hub-relay-registry
 */
import { COMPUTER_PRESENCE_LEASE_MS } from '@dorkos/shared/wire/status';
import { logger } from '../../../lib/logger.js';
import type { HubComputerConnection } from './computer-connection.js';

/** Most unproved dials one computer may have waiting at once. */
export const HUB_RELAY_MAX_PENDING_DIALS = 3;

/** How long a proved dial that reports its runs may wait for its first status. */
export const HUB_RELAY_AWAIT_STATUS_MS = 15_000;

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
}

/** What the registry reads from a connection's agent-computer link. */
export interface ChannelEndLink {
  /** Whether both sides agreed `computer.status.runs`. */
  readonly reportsRuns: boolean;
  /** The boot its first status named; `null` before one. */
  readonly bootId: string | null;
  /** When it last heard any frame, on the steady clock. */
  readonly heardAt: number;
}

/** The home's live and pending connections, by computer. */
export class HubRelayRegistry<C extends ChannelEnd = ChannelEnd> {
  private readonly live = new Map<string, C>();
  /** Each computer's dials not yet live, oldest first. */
  private readonly pending = new Map<string, C[]>();
  private readonly links = new WeakMap<ChannelEnd, ChannelEndLink>();
  private readonly waiting = new Map<C, ReturnType<typeof setTimeout>>();
  /** Computers in a run of refusals, each already told. */
  private readonly refusing = new Set<string>();
  private readonly promoted = new Set<ConnectionListener<C>>();
  private readonly duplicates = new Set<(computerId: string) => void>();

  /**
   * Hold the clock.
   *
   * @param steady - A steady clock, in milliseconds.
   */
  constructor(private readonly steady: () => number) {}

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
   * Note a connection's agent-computer link, so the registry can read it.
   *
   * @param end - The connection.
   * @param link - Its link.
   */
  noteLink(end: ChannelEnd, link: ChannelEndLink): void {
    this.links.set(end, link);
  }

  /**
   * Note a dial that has not proved itself yet, closing the oldest one for the
   * same computer once more than {@link HUB_RELAY_MAX_PENDING_DIALS} wait.
   *
   * @param connection - The new connection, still in its handshake.
   */
  notePending(connection: C): void {
    const waiting = [...(this.pending.get(connection.computerId) ?? []), connection];
    const evicted = waiting.splice(0, Math.max(0, waiting.length - HUB_RELAY_MAX_PENDING_DIALS));
    this.pending.set(connection.computerId, waiting);
    for (const older of evicted) older.close(1000);
  }

  /**
   * A connection proved itself. One that reports its runs waits for its first
   * status; any other becomes live now, unless a live one that reports its
   * runs is still heard. Pass as the connection's `onOpen`.
   *
   * @param connection - The connection whose `finish` just verified.
   */
  proved(connection: C): void {
    if (this.links.get(connection)?.reportsRuns) {
      const timer = setTimeout(() => {
        this.waiting.delete(connection);
        if (this.live.get(connection.computerId) !== connection) connection.close(1008);
      }, HUB_RELAY_AWAIT_STATUS_MS);
      (timer as { unref?: () => void }).unref?.();
      this.waiting.set(connection, timer);
      return;
    }
    if (this.heardReporting(this.live.get(connection.computerId), connection)) {
      this.refuse(connection);
      connection.close(1008);
      return;
    }
    this.makeLive(connection);
  }

  /**
   * A proved connection's first status named `bootId`: make it live, or say it
   * is refused. A connection that is no longer waiting is refused.
   *
   * @param connection - The connection.
   * @param bootId - The boot its status named.
   * @returns `live`, or `refused`, after which the caller answers and closes it.
   */
  claim(connection: C, bootId: string): 'live' | 'refused' {
    if (!this.waiting.has(connection)) return 'refused';
    const live = this.live.get(connection.computerId);
    const liveBoot = live ? this.links.get(live)?.bootId : null;
    if (liveBoot !== bootId && this.heardReporting(live, connection)) {
      this.refuse(connection);
      return 'refused';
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
   * Close every connection a computer has, live or pending. Called when it is
   * unlinked, and when the home shuts down.
   *
   * @param computerId - The computer to disconnect.
   */
  drop(computerId: string): void {
    for (const waiting of [...(this.pending.get(computerId) ?? [])]) waiting.close(1000);
    this.live.get(computerId)?.close(1000);
  }

  /** Close every relay connection this home holds. At shutdown. */
  closeAll(): void {
    for (const connection of [...[...this.pending.values()].flat(), ...this.live.values()]) {
      connection.close(1001);
    }
  }

  /** Whether `live` reports its runs and was heard within the presence lease. */
  private heardReporting(live: C | undefined, newcomer: C): boolean {
    if (!live || live === newcomer) return false;
    const link = this.links.get(live);
    if (!link?.reportsRuns || link.bootId === null) return false;
    return this.steady() - link.heardAt < COMPUTER_PRESENCE_LEASE_MS;
  }

  /** Refuse a second copy: told once per run of refusals. */
  private refuse(connection: C): void {
    this.unpend(connection);
    const { computerId } = connection;
    if (this.refusing.has(computerId)) return;
    this.refusing.add(computerId);
    logger.warn('[HubRelay] Two copies of a computer dialled at once; the second was refused');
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
    for (const listener of this.promoted) {
      try {
        listener(connection);
      } catch (error) {
        logger.warn('[HubRelay] A connection listener threw', { error: (error as Error).name });
      }
    }
  }

  /** Take a connection out of its computer's pending list, and stop its wait. */
  private unpend(connection: C): void {
    const timer = this.waiting.get(connection);
    if (timer) clearTimeout(timer);
    this.waiting.delete(connection);
    const waiting = this.pending.get(connection.computerId);
    if (!waiting) return;
    const kept = waiting.filter((c) => c !== connection);
    if (kept.length > 0) this.pending.set(connection.computerId, kept);
    else this.pending.delete(connection.computerId);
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

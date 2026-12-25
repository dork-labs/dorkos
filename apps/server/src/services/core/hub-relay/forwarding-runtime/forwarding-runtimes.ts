/**
 * The home's forwarding runtimes, one per agent computer and runtime type
 * (spec `space-computer-contract` §6.2, step W8, DOR-5289).
 *
 * - **Which computers**: each agent computer the home's records name with a
 *   `dork:host:` reference, learned at startup and whenever one of them dials
 *   ({@link ForwardingRuntimes.know}); an unlinked one is let go with all its
 *   runtimes ({@link ForwardingRuntimes.forget}).
 * - **Which runtimes**: each type a computer's latest report names, made as the
 *   report is applied, or on demand for a type that report names; never for a
 *   type nobody reported.
 * - **They stay while the computer is away**, so a chat bound to one keeps its
 *   binding; their reads then answer `REMOTE_COMPUTER_AWAY`.
 * - Each computer has one set of read places, shared by its runtimes, whose
 *   waiting reads all fail when its connection ends.
 * - **Native cards** (W14): a runtime's own ask read on a chat's stream is
 *   offered to {@link ForwardingRuntimes.nativeCards}, and each applied
 *   report makes or withdraws that computer's cards.
 *
 * The registry, the lock books and the bindings are handed in at startup
 * ({@link ForwardingWiring}): this module imports no other domain.
 *
 * @module services/core/hub-relay/forwarding-runtime/forwarding-runtimes
 */
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import { logger } from '../../../../lib/logger.js';
import { RELAY_COMPUTER_OFFLINE } from '../relay-call-errors.js';
import type { HubComputerConnection } from '../computer-connection.js';
import type { HomeComputers } from '../computer-status/home-computers.js';
import { forwardedRuntimeOf } from '@dorkos/shared/wire/reads';
import { remoteNativeAsk } from '@dorkos/shared/wire/read-answers';
import { NativeCards } from '../native-cards/native-cards.js';
import { ForwardingRuntime, forwardingType, type LockBook } from './forwarding-runtime.js';
import type { ReadChannel } from './read-channel.js';
import { ReadSlots } from './read-slots.js';

/** What startup hands the forwarding runtimes. */
export interface ForwardingWiring {
  /** Hold one in the registry's forwarding slot. */
  register(runtime: AgentRuntime): void;
  /** Let one go from it. */
  unregister(type: string): void;
  /** A new lock book for one runtime's chats. */
  locks(): LockBook;
  /** The runtime type a chat is bound to on the home, or `null`. */
  boundTo(sessionId: string): string | null;
  /** Whether a tool name is DorkOS's in any runtime's spelling, whatever runtime a computer names. */
  isDorkosTool(name: string): boolean;
}

/** An agent computer, as the home's record names it. */
export interface KnownComputer {
  /** Its channel id. */
  computerId: string;
  /** Its record's reference, `dork:host:<ULID>`; none, no forwarding runtimes. */
  hostId?: string;
  /** What a person calls it. */
  computerName?: string;
}

interface Host {
  computerId: string;
  hostId: string;
  name: string;
  slots: ReadSlots;
  runtimes: Map<string, ForwardingRuntime>;
}

/** The ULID of a `dork:host:` reference, or `null`. */
function hostUlid(hostRef: string | undefined): string | null {
  const match = /^dork:host:([0-9A-HJKMNP-TV-Z]{26})$/.exec(hostRef ?? '');
  return match ? match[1]! : null;
}

/**
 * A computer's live connection, as a forwarding runtime reads through it.
 *
 * @internal Exported for testing.
 */
export function connectionChannel(connection: HubComputerConnection): ReadChannel {
  return {
    agreed: () => connection.agreedFeatures,
    open: (ask, onFrame, onEnd) => connection.openRead(ask, onFrame, onEnd),
  };
}

/** Every forwarding runtime this home holds. */
export class ForwardingRuntimes {
  private wiring: ForwardingWiring | null = null;
  private readonly hosts = new Map<string, Host>();
  /** Every computer's native cards, keyed by computer, boot, run and ask. W16 answers them. */
  readonly nativeCards: NativeCards;

  /**
   * Hold this home's forwarding runtimes, made as its computers report.
   *
   * @param home - This home's view of its computers.
   * @param connection - A computer's live connection, or `null`.
   */
  constructor(
    private readonly home: HomeComputers<HubComputerConnection>,
    private readonly connection: (computerId: string) => HubComputerConnection | null
  ) {
    // Until startup wires the check, every tool counts as DorkOS's, so no card is made.
    this.nativeCards = new NativeCards(
      () => home.clock.steady(),
      (name) => this.wiring?.isDorkosTool(name) ?? true
    );
    home.onReport((computerId) => this.reported(computerId));
  }

  /**
   * Startup hands over the registry, the lock books and the bindings. `null` withdraws them.
   *
   * @param wiring - See {@link ForwardingWiring}.
   */
  wire(wiring: ForwardingWiring | null): void {
    this.wiring = wiring;
  }

  /**
   * Know an agent computer from the home's record of it.
   *
   * @param computer - The record.
   */
  know(computer: KnownComputer): void {
    const hostId = hostUlid(computer.hostId);
    if (hostId === null) return;
    const name = computer.computerName ?? 'Another computer';
    const held = this.hosts.get(computer.computerId);
    if (held && held.hostId === hostId) {
      held.name = name;
      return;
    }
    if (held) this.forget(computer.computerId);
    this.hosts.set(computer.computerId, {
      computerId: computer.computerId,
      hostId,
      name,
      slots: new ReadSlots(),
      runtimes: new Map(),
    });
  }

  /**
   * Let an unlinked computer go, with every forwarding runtime it had.
   *
   * @param computerId - Its channel id.
   */
  forget(computerId: string): void {
    const host = this.hosts.get(computerId);
    if (!host) return;
    this.hosts.delete(computerId);
    this.nativeCards.forgetHost(host.hostId);
    host.slots.failWaiting(RELAY_COMPUTER_OFFLINE);
    for (const type of host.runtimes.keys())
      this.wiring?.unregister(forwardingType(host.hostId, type));
  }

  /**
   * A computer's connection ended: its waiting reads fail now, not when a place frees.
   *
   * @param computerId - Its channel id.
   */
  dropped(computerId: string): void {
    this.hosts.get(computerId)?.slots.failWaiting(RELAY_COMPUTER_OFFLINE);
  }

  /**
   * Make the forwarding runtime for `type`, the registry's resolver: only for
   * a well-formed type whose computer is known and whose latest report names
   * that runtime, so a type a caller made up never makes one. (A chat bound to
   * a runtime its computer has not reported since the home started waits for
   * that report; W15, which binds chats, decides how such a chat reads.)
   *
   * @param type - `remote:<hostId>:<runtimeType>`.
   */
  resolve(type: string): void {
    const named = forwardedRuntimeOf(type);
    if (!named) return;
    const host = [...this.hosts.values()].find((one) => one.hostId === named.hostId);
    const report = host ? this.home.reports.latest(host.computerId) : null;
    if (!host || !report?.runs.runtimes.some((one) => one.type === named.runtimeType)) return;
    this.ensure(host, named.runtimeType);
  }

  /** A report was applied: make a runtime for each type it names. */
  private reported(computerId: string): void {
    const host = this.hosts.get(computerId);
    const report = this.home.reports.latest(computerId);
    if (!host || !report) return;
    this.nativeCards.statusApplied(host.hostId, report.bootId, report.runs);
    for (const { type } of report.runs.runtimes) {
      const runtime = this.ensure(host, type);
      // What the runtime says about reading, once, so it answers while away.
      if (runtime && !runtime.isDescribed) {
        runtime.describe().catch((error: unknown) => {
          logger.info('[HubRelay] A computer did not describe its runtime', {
            error: (error as Error).name,
          });
        });
      }
    }
  }

  private ensure(host: Host, runtimeType: string): ForwardingRuntime | null {
    const wiring = this.wiring;
    if (!wiring) return null;
    const held = host.runtimes.get(runtimeType);
    if (held) return held;
    const { computerId } = host;
    const runtime = new ForwardingRuntime({
      hostId: host.hostId,
      runtimeType,
      computerName: () => host.name,
      channel: () => {
        const live = this.connection(computerId);
        return live?.connected ? connectionChannel(live) : null;
      },
      present: () => this.home.present(computerId),
      bootId: () => this.home.reports.latest(computerId)?.bootId ?? null,
      reportedFolders: () =>
        (this.home.reports.latest(computerId)?.runs.chats ?? [])
          .filter((chat) => chat.runtimeType === runtimeType)
          .map((chat) => chat.cwd),
      slots: host.slots,
      ends: {
        chats: () => this.home.reports.latest(computerId)?.runs.chats ?? [],
        connection: () => {
          const live = this.connection(computerId);
          return live?.connected ? live : null;
        },
      },
      locks: wiring.locks(),
      boundTo: (sessionId) => wiring.boundTo(sessionId),
      offerAsk: (raw) => {
        const ask = remoteNativeAsk(raw);
        // A new boot's connection is promoted only after its first status, so its reads
        // carry that boot. A late frame from an older connection can at worst be offered
        // under the newer boot, on the same computer, where no status lists it.
        const bootId = this.home.reports.latest(computerId)?.bootId;
        if (!ask || !bootId) return;
        this.nativeCards.offer({
          ...ask,
          hostId: host.hostId,
          bootId,
          runtime: runtimeType,
          computerName: host.name,
        });
      },
    });
    host.runtimes.set(runtimeType, runtime);
    wiring.register(runtime);
    return runtime;
  }
}

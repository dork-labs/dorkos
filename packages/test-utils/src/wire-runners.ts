/**
 * The two runners of the wire conformance suite (spec
 * `space-computer-contract` §12, step W3): in process, and over the wire.
 * Both give a case the same ends ({@link WireEnds}), so a case is written
 * once. Neither imports the server; the server hands its pieces in.
 *
 * Each start makes one home process (its fake call server, its view of its
 * computers, and a log of what it wrote to the computer record), which every
 * connection to it shares: a redial, a second copy of the computer, or a
 * computer restart meets the same home.
 *
 * @module test-utils/wire-runners
 */
import { Wire } from './relay-socket-pair.js';
import { WIRE_COMPUTER_ID, fakeComputer } from './wire-fakes.js';
import {
  CHAT_ONLY_HOME,
  HomeProcess,
  settle,
  wireIdentity,
  wireReport,
} from './wire-runner-pieces.js';
import { bootOverWire, uncheckedInProcess, uncheckedOverWire } from './wire-runner-raw.js';
import { InProcessStreams } from './wire-runner-streams.js';
import type {
  HomeParts,
  InProcessEnd,
  InProcessParts,
  OverWireParts,
  WireComputerView,
  WireEnds,
  WireReadChannel,
  WireReadServer,
  WireRunner,
  WireStart,
} from './wire-conformance.js';

/** A home's forwarding runtime over whichever channel is current (step W8). */
function forwardingOver(
  parts: HomeParts,
  home: HomeProcess,
  channel: () => WireReadChannel | null
): WireEnds['forwarding'] {
  return (runtimeType, folders = []) =>
    parts.forwarding({
      channel,
      bootId: () => home.state.latest(WIRE_COMPUTER_ID)?.bootId ?? null,
      runtimeType,
      folders,
    });
}

/** The boot a restarted computer process reports: a new process, a new boot. */
const RESTARTED_BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';

/** The ends' options after one side restarted naming `features`. */
function restarted(
  options: WireStart,
  side: 'home' | 'computer',
  features: readonly string[],
  extra: Partial<WireStart> = {}
): WireStart {
  return side === 'home'
    ? { ...options, ...extra, home: features as WireStart['home'] }
    : { ...options, ...extra, computer: features, bootId: RESTARTED_BOOT };
}

/**
 * One in-process connection: the two links and a queue between them. Each
 * side has its own `up`: the side that closes knows at once, and the other
 * learns at the next delivery, as over a socket.
 */
class InProcessConnection {
  homeUp = true;
  computerUp = true;
  sent = 0;
  readonly queue: (() => void)[] = [];
  readonly computer: ReturnType<InProcessParts['computerLink']>;
  readonly link: NonNullable<ReturnType<InProcessParts['homeLink']>>;
  readonly end: InProcessEnd;
  /** The computer's read server, when the case gave it something to read (W8). */
  readonly reads: WireReadServer | null;
  /** Every frame the read server was handed. */
  readonly readsHandled: unknown[] = [];
  /** The home's open reads and streams on this connection (W8). */
  readonly streams: InProcessStreams;

  constructor(
    private readonly parts: InProcessParts,
    options: WireStart,
    readonly home: HomeProcess
  ) {
    const { homeRole, pinRole } = wireIdentity(options);
    const up = () => this.homeUp;
    this.end = {
      computerId: WIRE_COMPUTER_ID,
      get connected() {
        return up();
      },
      close: () => this.homeClosed(),
    };
    const report = wireReport(options);
    this.reads = options.reads ? parts.readServer(options.reads) : null;
    // The hello the real dialer would send, read by both ends.
    const hello = parts.computerHello(options.computer, pinRole, report, this.reads?.features());
    this.streams = new InProcessStreams(
      this.toComputer,
      () => (this.homeUp ? this.link.agreed : []),
      () => hello
    );
    this.computer = parts.computerLink(hello, pinRole, this.toHome, report);
    this.link =
      parts.homeLink(hello, home.fake, this.toComputer, homeRole, home.state, this.end) ??
      CHAT_ONLY_HOME;
    // The home's connection sends the features frame first, then nothing else.
    if (this.link.featuresFrame) this.toComputer(JSON.stringify(this.link.featuresFrame));
    this.pump();
  }

  /** The home sends one frame to the computer. */
  readonly toComputer = (text: string): boolean => {
    if (!this.homeUp) return false;
    this.queue.push(() => {
      if (!this.computerUp) return;
      const read = this.computer.read(text);
      if (read.kind === 'close') return this.computerClosed();
      const frame = read.frame as { type?: string; streamId?: string } | undefined;
      if (read.kind === 'web' && frame?.type === 'stream.close') this.reads?.stop(frame.streamId!);
      if (read.kind !== 'read' || !this.reads) return;
      this.readsHandled.push(read.frame);
      this.reads.handle(read.frame as never, (out) => this.toHome(JSON.stringify(out)));
    });
    return true;
  };

  /** The computer sends one frame to the home. */
  readonly toHome = (text: string): boolean => {
    if (!this.computerUp) return false;
    this.sent += 1;
    this.queue.push(() => {
      if (!this.homeUp) return;
      const read = this.link.read(text);
      if (read.kind === 'close') this.homeClosed();
      else if (read.kind === 'frame') this.streams.deliver(read.frame);
    });
    return true;
  };

  /** Deliver everything queued. */
  pump(): void {
    while (this.queue.length > 0) this.queue.shift()!();
  }

  /** Cut the link: both sides hear it now, and nothing in flight lands. */
  drop(): void {
    this.computerUp = false;
    this.computer.closeAll();
    this.reads?.closeAll();
    this.queue.length = 0;
    this.endHome();
  }

  /** The computer's end, as a case reads it. */
  view(): WireComputerView {
    return {
      agreed: () => (this.computerUp ? this.computer.agreed : []),
      connected: () => this.computerUp,
      call: (call, signal) => this.computer.call(call, this.toHome, signal),
      sent: () => this.sent,
      duplicate: () => this.computer.duplicate,
    };
  }

  private computerClosed(): void {
    this.computerUp = false;
    this.computer.closeAll();
    this.reads?.closeAll();
    this.queue.push(() => this.endHome());
  }

  private homeClosed(): void {
    if (!this.homeUp) return;
    this.endHome();
    this.queue.push(() => {
      this.computerUp = false;
      this.computer.closeAll();
      this.reads?.closeAll();
    });
  }

  private endHome(): void {
    if (!this.homeUp) return;
    this.homeUp = false;
    this.streams.closeAll();
    this.parts.homeClosed(this.home.state, this.end);
  }
}

/** Deliver what every connection has queued. */
function settleAll(connections: () => readonly InProcessConnection[]): Promise<void> {
  return settle(
    () => {
      for (const one of connections()) one.pump();
    },
    () => connections().reduce((sum, one) => sum + one.queue.length, 0)
  );
}

/**
 * The in-process runner: the server's two links, joined by a queue. The
 * shapes that cross are the shapes the wire carries, with no channel.
 *
 * @param parts - The server's links.
 */
export function inProcessRunner(parts: InProcessParts): WireRunner {
  return {
    name: 'in process',
    start: async (options) => {
      let home = new HomeProcess(parts, options);
      let opts = options;
      let current = new InProcessConnection(parts, opts, home);
      const all: InProcessConnection[] = [current];
      const ends: WireEnds = {
        get home() {
          return home.view(
            () => current.link.agreed,
            () => current.homeUp
          );
        },
        get computer() {
          return current.view();
        },
        copy: async ({ bootId, bootKey, features, reports }) => {
          const copy = new InProcessConnection(
            parts,
            {
              ...opts,
              bootId,
              ...(bootKey ? { bootKey } : {}),
              ...(reports === false ? { reports } : {}),
              computer: features ?? opts.computer,
            },
            home
          );
          all.push(copy);
          return copy.view();
        },
        settle: () => settleAll(() => all),
        drop: () => {
          for (const one of all) one.drop();
        },
        restart: async (side, features, extra) => {
          current.drop();
          opts = restarted(opts, side, features, extra);
          // A restarted home is a new home process; a restarted computer meets the same home.
          if (side === 'home') {
            home.state.stop();
            home = new HomeProcess(parts, opts);
          }
          current = new InProcessConnection(parts, opts, home);
          all.push(current);
          return ends;
        },
        redial: async () => {
          current.drop();
          current = new InProcessConnection(parts, opts, home);
          all.push(current);
        },
        stop: () => home.state.stop(),
        forwarding: forwardingOver(parts, home, () =>
          current.homeUp ? current.streams.channel() : null
        ),
        readsHandled: () => all.flatMap((one) => one.readsHandled),
      };
      return ends;
    },
    startUnchecked: async (options) =>
      uncheckedInProcess(parts, options, new HomeProcess(parts, options)),
  };
}

/**
 * The over-the-wire runner: the real dialer and the real hub connection, with
 * the real channel cryptography, over the in-memory socket pair.
 *
 * @param parts - The server's real ends.
 */
export function overWireRunner(parts: OverWireParts): WireRunner {
  return {
    name: 'over the wire',
    start: async (options) => {
      let opts = options;
      let home = new HomeProcess(parts, options);
      const wires: Wire[] = [];
      const handled: unknown[] = [];
      const identity = wireIdentity(options);
      /** One computer process: its dialer and the wire it last dialled on. */
      const process = (start: WireStart) => {
        let wire = new Wire();
        let homeEnd: ReturnType<OverWireParts['home']> | null = null;
        // Each dial meets a new home connection, as the real endpoint makes one.
        const connect = () => {
          homeEnd = parts.home(wire.hub, home.fake, wireIdentity(start), home.state);
          return wire.computer;
        };
        const reads = start.reads ? parts.readServer(start.reads) : undefined;
        const computer = parts.computer(
          connect,
          fakeComputer(start.computer),
          start.now,
          identity,
          wireReport(start),
          reads ? watched(reads, handled) : undefined
        );
        let handshake = 0;
        const dial = () => {
          wire = new Wire();
          wires.push(wire);
          computer.open();
          wire.computer.fire('open');
          wire.pump();
          handshake = wire.computer.sent.length;
        };
        dial();
        const view: WireComputerView = {
          agreed: () => computer.agreedFeatures,
          connected: () => computer.connected,
          call: (call, signal) => computer.call(call, signal),
          sent: () => wire.computer.sent.length - handshake,
          duplicate: () => computer.duplicate,
        };
        return {
          view,
          dial,
          drop: () => wire.drop(),
          homeEnd: () => homeEnd,
        };
      };
      let current = process(opts);
      const all = [current];
      const ends: WireEnds = {
        get home() {
          return home.view(
            () => current.homeEnd()?.agreedFeatures ?? [],
            () => current.homeEnd()?.connected === true
          );
        },
        get computer() {
          return current.view;
        },
        copy: async ({ bootId, bootKey, features, reports }) => {
          const copy = process({
            ...opts,
            bootId,
            ...(bootKey ? { bootKey } : {}),
            ...(reports === false ? { reports } : {}),
            computer: features ?? opts.computer,
          });
          all.push(copy);
          return copy.view;
        },
        settle: () =>
          settle(
            () => {
              for (const wire of wires) wire.pump();
            },
            () => wires.reduce((sum, wire) => sum + wire.queue.length, 0)
          ),
        drop: () => {
          for (const one of all) one.drop();
        },
        restart: async (side, features, extra) => {
          current.drop();
          opts = restarted(opts, side, features, extra);
          if (side === 'home') {
            // A restarted home is a new home process; the computer dials it again.
            home.state.stop();
            home = new HomeProcess(parts, opts);
            current.dial();
          } else {
            // A restarted computer is a new process with a new dialer.
            current = process(opts);
            all.push(current);
          }
          return ends;
        },
        redial: async () => {
          current.drop();
          current.dial();
        },
        stop: () => home.state.stop(),
        forwarding: forwardingOver(parts, home, () => {
          const end = current.homeEnd();
          return end?.connected ? end.channel() : null;
        }),
        readsHandled: () => handled,
      };
      return ends;
    },
    boot: async (options) => bootOverWire(parts, options),
    startUnchecked: async (options) =>
      uncheckedOverWire(parts, options, new HomeProcess(parts, options)),
  };
}

/** A read server that notes each frame it is handed. */
function watched(server: WireReadServer, handled: unknown[]): WireReadServer {
  return {
    features: () => server.features(),
    handle: (frame, emit) => {
      handled.push(frame);
      server.handle(frame, emit);
    },
    stop: (streamId) => server.stop(streamId),
    closeAll: () => server.closeAll(),
  };
}

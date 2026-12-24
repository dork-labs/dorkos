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
  agentsView,
  copiesFor,
  reportWithFacts,
  restartedCopies,
  rulesFor,
  settle,
  wireIdentity,
} from './wire-runner-pieces.js';
import { InProcessRequests, type WatchedCopies } from './wire-agents.js';
import { InProcessControl, rulesView, type WireRulesComputer } from './wire-rules.js';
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
  /** The home's sync requests on this connection (W11). */
  readonly requests: InProcessRequests;
  /** The home's control requests on this connection: its rules copies (W10). */
  readonly control: InProcessControl;

  constructor(
    private readonly parts: InProcessParts,
    options: WireStart,
    readonly home: HomeProcess,
    private readonly copies: WatchedCopies | null = null,
    live = true,
    private readonly rules: WireRulesComputer | null = null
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
    const report = reportWithFacts(options, copies);
    this.reads = options.reads ? parts.readServer(options.reads) : null;
    // The hello the real dialer would send, read by both ends.
    const hello = parts.computerHello(
      options.computer,
      pinRole,
      report,
      this.reads?.features(),
      copies?.features(),
      rules?.features()
    );
    const agreed = () => (this.homeUp ? this.link.agreed : []);
    this.streams = new InProcessStreams(this.toComputer, agreed);
    this.requests = new InProcessRequests(this.toComputer, agreed);
    this.control = new InProcessControl(WIRE_COMPUTER_ID, this.toComputer, agreed);
    this.computer = parts.computerLink(hello, pinRole, this.toHome, report, rules ?? undefined);
    this.link =
      parts.homeLink(hello, home.fake, this.toComputer, homeRole, home.state, this.end) ??
      CHAT_ONLY_HOME;
    // The live connection is the one the home's sync and rules copies send through (W10, W11).
    if (live) {
      home.channel = () => (this.homeUp ? this.requests : null);
      home.rulesChannel = () => (this.homeUp ? this.control : null);
    }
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
      if (read.kind === 'agents' && this.copies) {
        this.copies.handle(read.frame, (out) => this.toHome(JSON.stringify(out)), read.launch);
      }
      if ((read.kind === 'rules' || read.kind === 'turn') && this.rules) {
        this.rules.handle(read.frame as never, (out) => this.toHome(JSON.stringify(out)));
      }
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
      else if (read.kind === 'frame') {
        this.streams.deliver(read.frame);
        this.requests.deliver(read.frame);
        this.control.deliver(read.frame);
      }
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
    this.requests.closeAll();
    this.control.closeAll();
    this.parts.homeClosed(this.home.state, this.end);
  }
}

/** Deliver what every connection has queued, and wait for the copies' writes (W11). */
function settleAll(
  connections: () => readonly InProcessConnection[],
  copies: () => WatchedCopies | null
): Promise<void> {
  return settle(
    () => {
      for (const one of connections()) one.pump();
    },
    () => connections().reduce((sum, one) => sum + one.queue.length, 0),
    async () => copies()?.idle()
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
      // The home's disk, kept across its restarts (W11).
      const disk = {};
      let home = new HomeProcess(parts, options, disk);
      let opts = options;
      // One computer process's copies, kept across its redials (W11).
      let copies = copiesFor(parts, opts);
      // One computer process's rules copies, kept across its redials (W10).
      let rules = rulesFor(parts, opts);
      const connect = () => new InProcessConnection(parts, opts, home, copies, true, rules);
      let current = connect();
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
            home,
            null,
            false
          );
          all.push(copy);
          return copy.view();
        },
        settle: () =>
          settleAll(
            () => all,
            () => copies
          ),
        drop: () => {
          for (const one of all) one.drop();
        },
        restart: async (side, features, extra) => {
          current.drop();
          opts = restarted(opts, side, features, extra);
          // A restarted home is a new home process; a restarted computer meets the same home.
          if (side === 'home') {
            home.state.stop();
            home = new HomeProcess(parts, opts, disk);
          } else {
            // A new process: on a new disk it holds no copies; on the same one, it reads them back.
            copies = await restartedCopies(parts, opts, copies);
            rules = rulesFor(parts, opts);
          }
          current = connect();
          all.push(current);
          return ends;
        },
        redial: async () => {
          current.drop();
          current = connect();
          all.push(current);
        },
        stop: () => home.state.stop(),
        forwarding: forwardingOver(parts, home, () =>
          current.homeUp ? current.streams.channel() : null
        ),
        readsHandled: () => all.flatMap((one) => one.readsHandled),
        get agents() {
          return agentsView(home, () => copies);
        },
        get rules() {
          return rulesView(
            home.rules,
            () => home.rulesChannel(),
            () => rules
          );
        },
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
      // The home's disk, kept across its restarts (W11).
      const disk = {};
      let home = new HomeProcess(parts, options, disk);
      const wires: Wire[] = [];
      const handled: unknown[] = [];
      const identity = wireIdentity(options);
      /** One computer process: its dialer and the wire it last dialled on. */
      const process = (start: WireStart, live = true, kept?: WatchedCopies | null) => {
        let wire = new Wire();
        let homeEnd: ReturnType<OverWireParts['home']> | null = null;
        // This process's copies, kept across its redials (W11).
        const copies = live ? (kept === undefined ? copiesFor(parts, start) : kept) : null;
        // This process's rules copies, kept across its redials (W10).
        const rules = live ? rulesFor(parts, start) : null;
        // Each dial meets a new home connection, as the real endpoint makes one.
        const connect = () => {
          const end = parts.home(wire.hub, home.fake, wireIdentity(start), home.state);
          homeEnd = end;
          // The live process's connection is the one the home's sync and rules copies send through.
          if (live) {
            home.channel = () => (end.connected ? end.agents() : null);
            home.rulesChannel = () => (end.connected ? end.rules() : null);
          }
          return wire.computer;
        };
        const reads = start.reads ? parts.readServer(start.reads) : undefined;
        const computer = parts.computer(
          connect,
          fakeComputer(start.computer),
          start.now,
          identity,
          reportWithFacts(start, copies),
          reads ? watched(reads, handled) : undefined,
          copies ?? undefined,
          rules ?? undefined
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
          copies,
          rules,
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
          const copy = process(
            {
              ...opts,
              bootId,
              ...(bootKey ? { bootKey } : {}),
              ...(reports === false ? { reports } : {}),
              computer: features ?? opts.computer,
            },
            false
          );
          all.push(copy);
          return copy.view;
        },
        settle: () =>
          settle(
            () => {
              for (const wire of wires) wire.pump();
            },
            () => wires.reduce((sum, wire) => sum + wire.queue.length, 0),
            async () => current.copies?.idle()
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
            home = new HomeProcess(parts, opts, disk);
            current.dial();
          } else {
            // A restarted computer is a new process with a new dialer.
            current = process(opts, true, await restartedCopies(parts, opts, current.copies));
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
        get agents() {
          return agentsView(home, () => current.copies);
        },
        get rules() {
          return rulesView(
            home.rules,
            () => home.rulesChannel(),
            () => current.rules
          );
        },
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

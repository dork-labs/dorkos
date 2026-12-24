/**
 * The wire conformance suite (spec `space-computer-contract` §12, step W3).
 *
 * Every case runs twice (invariant N1): once **in process**, with the home's
 * link and the computer's link joined by a plain queue and no channel, and
 * once **over the wire**, with the real dialer, the real hub connection and the
 * real channel cryptography over the in-memory socket pair. A case passes only
 * when both runs pass, and each run must really start its ends and really
 * assert something ({@link runWireCase}).
 *
 * This package never imports the server (the server depends on it), so the
 * server hands its real pieces in ({@link WireParts}), the way
 * `runtimeConformance` takes a runtime factory. The runners are in
 * `wire-runners.ts`.
 *
 * **Adding a case.** A step writes its cases in `wire-cases/<step>.ts` as
 * {@link WireCase}s, written once against {@link WireRunner}, and adds them to
 * {@link WIRE_CASES}. Nothing else changes: the server's one call to
 * {@link wireConformance} runs them both ways. A case about the channel itself
 * (the handshake's keys) has no in-process form: it says why in
 * {@link WireCase.channelOnly}, and runs over the wire alone.
 *
 * @module test-utils/wire-conformance
 */
import { describe, expect, it } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { RelayCall } from '@dorkos/shared/session-relay-agent-computer';
import type { RelayComputerFrame, RelayError } from '@dorkos/shared/session-relay';
import type { AgentComputerFeature } from '@dorkos/shared/wire/features';
import type { WireSocket } from './relay-socket-pair.js';
import type { FakeComputer, FakeHome, WireAdmit } from './wire-fakes.js';
import { HELLO_CASES } from './wire-cases/hello.js';
import { DIAL_CASES } from './wire-cases/dial.js';
import { IDENTITY_CASES } from './wire-cases/identity.js';
import { STATUS_CASES } from './wire-cases/status.js';
import { INSTANCE_CASES } from './wire-cases/instance.js';
import { READ_CASES } from './wire-cases/reads.js';
import { AGENT_CASES } from './wire-cases/agents.js';
import { LAUNCH_CASES } from './wire-cases/launch.js';
import { RULES_CASES } from './wire-cases/rules.js';
import { inProcessRunner, overWireRunner } from './wire-runners.js';
import type {
  WireRulesChannel,
  WireRulesComputer,
  WireRulesHome,
  WireRulesView,
} from './wire-rules.js';
import type {
  WatchedCopies,
  WireAgentFacts,
  WireAgentsChannel,
  WireAgentsComputer,
  WireAgentsHome,
  WireAgentsStart,
  WireComputerRuntimes,
  WireSyncAnswer,
} from './wire-agents.js';
import type { AgentsSyncRequest } from '@dorkos/shared/wire/agents';

export type {
  WireAgentFacts,
  WireAgentsChannel,
  WireAgentsComputer,
  WireAgentsHome,
  WireAgentsStart,
  WireComputerRuntimes,
  WireLaunchFacts,
  WireSyncAnswer,
  WireSyncOutcome,
} from './wire-agents.js';

export type {
  WireControlAnswer,
  WireRulesChannel,
  WireRulesComputer,
  WireRulesForge,
  WireRulesHome,
  WireRulesPut,
  WireRulesResult,
  WireRulesView,
} from './wire-rules.js';

export {
  fakeComputer,
  fakeHome,
  type FakeComputer,
  type FakeHome,
  type WireAdmit,
} from './wire-fakes.js';
export { inProcessRunner, overWireRunner } from './wire-runners.js';

/** A call's outcome as the computer sees it: the answer body, or why there is none. */
export type WireCallOutcome = { ok: true; body: unknown } | { ok: false; error: RelayError };

/** One opened inner frame, as a raw end reads it. */
export interface WireInnerFrame {
  type: string;
  id?: unknown;
  ok?: unknown;
  body?: unknown;
  error?: unknown;
  features?: unknown;
}

/** What a linked computer is, on either end's own record (step W2). */
export type WireRole = 'computer' | 'agent-computer';

/** Who each end is, as the other end's record has it. */
export interface WireIdentity {
  /** What the home's record of the computer says it is. */
  homeRole: WireRole;
  /** What the computer's pin says it was linked as. */
  pinRole: WireRole;
  /** The end, if any, that proves itself with a key the other end never pinned. */
  forged?: 'home' | 'computer';
}

/** What both ends are started with. */
export interface WireStart extends Partial<WireIdentity> {
  /** What the computer names in its `hello`. */
  computer: readonly string[];
  /** The features the home serves. */
  home: readonly AgentComputerFeature[];
  /** Calls the home takes and never answers, so a drop can land mid-call. */
  hold?: readonly RelayCall['op'][];
  /** The home's own policy for each call, run in arrival order (step W7). */
  admit?: WireAdmit;
  /** The boot the computer reports (step W7); `WIRE_BOOT` when not given. */
  bootId?: string;
  /** The boot key it reports; {@link wireBootKey} of its boot when not given. */
  bootKey?: string;
  /** Whether the computer is a build that reports itself (W7 on); `true` when not given. */
  reports?: boolean;
  /** The clock both ends read, steady and wall alike; the live clocks when not given. */
  now?: () => number;
  /** What the computer's read server reads (step W8); none, it serves no reads. */
  reads?: WireReadBacking;
  /** The home's agents and the computer's copies of them (step W11); none, no sync. */
  agents?: WireAgentsStart;
  /** Both ends keep rules copies (step W10), on the case's clock; none, neither names `rules.copy`. */
  rules?: boolean;
}

/** What a computer's read server reads (step W8): its runtimes, and where each chat is. */
export interface WireReadBacking {
  /** Its runtimes, by type. */
  runtimes: Record<string, AgentRuntime>;
  /** Its chats: each one's runtime type and folder. */
  chats: Record<string, { runtime: string; cwd: string }>;
}

/** A computer's read server, as the server builds it (step W8). */
export interface WireReadServer {
  features(): readonly string[];
  handle(frame: never, emit: (frame: RelayComputerFrame) => void): void;
  stop(streamId: string): void;
  closeAll(): void;
}

/** One stream frame, as the home reads it. */
export interface WireStreamFrame {
  event: string;
  data?: unknown;
  id?: string;
}

/** The home's channel to a computer, as a forwarding runtime reads through it (step W8). */
export interface WireReadChannel {
  agreed(): readonly string[];
  open(
    ask: never,
    onFrame: (frame: WireStreamFrame) => void,
    onEnd: (error?: RelayError) => void
  ): () => void;
}

/** What a case's forwarding runtime is made over (step W8). */
export interface WireForwardingOptions {
  /** The live channel, or `null` while the computer is away. */
  channel: () => WireReadChannel | null;
  /** The boot the computer last reported. */
  bootId: () => string | null;
  /** The runtime's type on the computer. */
  runtimeType: string;
  /** Folders the computer reported for this runtime's chats. */
  folders: readonly string[];
}

export { WIRE_BOOT, WIRE_COMPUTER_ID } from './wire-fakes.js';

/** What the home wrote to its computer record, in order (step W7). */
export interface WireRecordLog {
  readonly seen: { computerId: string; at: string }[];
  readonly hello: { computerId: string; features: readonly string[]; appVersion: string }[];
  readonly duplicate: string[];
  /** Each run of refusals a computer reported, kept as one event (step W6). */
  readonly refused: { computerId: string; count: number; since: string }[];
}

/**
 * The home's view of its computers beyond each connection, as the server
 * builds it (step W7): one per home, shared by every connection to it.
 */
export interface WireHomeState {
  /** Whether the computer is present now. */
  present(computerId: string): boolean;
  /** When the home last heard it, or `null`. */
  lastHeardAt(computerId: string): string | null;
  /** Its latest applied report, or `null`. */
  latest(computerId: string): { bootId: string; statusId: string; runtimes: string[] } | null;
  /** The agents' facts its latest applied report named (step W11). */
  reportedFacts(computerId: string): { agentId: string; version: number }[];
  /** Stop the home's timers. */
  stop(): void;
}

/** The home's end, as a case reads it. */
export interface WireHomeView {
  /** The agent-computer features this home agreed to. */
  agreed(): readonly string[];
  /** Whether the connection is up on the home's side. */
  connected(): boolean;
  /** Every call the home served. */
  readonly served: readonly RelayCall[];
  /** The home's view of its computers. */
  readonly state: WireHomeState;
  /** What it wrote to the computer record. */
  readonly records: WireRecordLog;
  /** Answer every call the home holds. */
  release(): void;
  /** How many served calls a `cancel` aborted. */
  cancelled(): number;
}

/** A computer's end of one connection. */
export interface WireComputerView {
  /** The agent-computer features this computer agreed to. */
  agreed(): readonly string[];
  /** Whether the connection is up on the computer's side. */
  connected(): boolean;
  /** Make one call through the computer's own check; settle to deliver it. */
  call(call: RelayCall, signal?: AbortSignal): Promise<WireCallOutcome>;
  /** How many frames the computer has sent since the hello. */
  sent(): number;
  /** Whether its home refused its status: another copy is live. */
  duplicate(): boolean;
}

/** Both ends of one connection. */
export interface WireEnds {
  /** The home's end. */
  readonly home: WireHomeView;
  /** The computer's end. */
  readonly computer: WireComputerView;
  /**
   * Start a second process of the same computer, with the same pin, dialling
   * the same home (step W7). It names `bootId`, and `bootKey` (the boot's own
   * by default) and `features` (the first's by default). The first stays.
   */
  copy(copy: WireCopy): Promise<WireComputerView>;
  /** Deliver everything in flight, and let served calls answer. */
  settle(): Promise<void>;
  /** Cut the link with whatever was in flight. */
  drop(): void;
  /**
   * Restart one side as a new process naming `features`, and connect again.
   * The agreed set is worked out afresh from the new hellos. Returns these
   * same ends, now on the new connection.
   */
  restart(
    side: 'home' | 'computer',
    features: readonly string[],
    extra?: Partial<WireStart>
  ): Promise<WireEnds>;
  /** Cut the computer's connection and dial the same home again, as the same process. */
  redial(): Promise<void>;
  /** Stop the home's timers. */
  stop(): void;
  /**
   * The home's forwarding runtime for a runtime on this computer (step W8),
   * over whichever connection is current when it reads.
   *
   * @param runtimeType - The runtime's type on the computer.
   * @param folders - Folders the computer reported for it.
   */
  forwarding(runtimeType: string, folders?: readonly string[]): AgentRuntime;
  /** Every frame the computer's read server was handed, in order. */
  readsHandled(): readonly unknown[];
  /** The home's sync and the computer's copies (step W11), when the case has agents. */
  readonly agents: WireAgentsView | null;
  /** The home's rules copies and the computer's (step W10), when the case has them. */
  readonly rules: WireRulesView | null;
}

/** The home's sync and the computer's copies, as a case drives and reads them (step W11). */
export interface WireAgentsView extends WireAgentsHome {
  /** The current computer process's copies, watched. */
  readonly copies: WatchedCopies;
  /** Change an agent's facts on the home; Mesh is told only by `changed`. */
  change(agentId: string, facts: WireAgentFacts): void;
  /** Send one request on the home's live channel, past its sync. */
  send(request: AgentsSyncRequest): Promise<WireSyncAnswer>;
}

/** A home faced by a computer that skips its own checks. */
export interface UncheckedEnds {
  /** The home's end. */
  readonly home: WireHomeView;
  /** Every frame the home sent this computer, in order. */
  received(): readonly WireInnerFrame[];
  /** Send one call as is, with `id` if given, and return the home's answer once it comes. */
  send(call: RelayCall, id?: string): Promise<WireCallOutcome>;
  /** Send one call as is, and do not wait for its answer. */
  post(call: RelayCall, id: string): void;
  /** Send `cancel` for a call id. */
  cancel(id: string): Promise<void>;
  /** Send a heartbeat, as a computer does to show it is there. */
  heartbeat(): Promise<void>;
  /** Dial the same home again as the same computer, keeping this connection open; naming `computer` if given. */
  another(computer?: readonly string[]): Promise<UncheckedEnds>;
  /** Deliver what is in flight. */
  settle(): Promise<void>;
  /** Cut the link. */
  drop(): void;
  /** Dial the same home again, on a new connection, as the same computer. */
  redial(): Promise<UncheckedEnds>;
}

/**
 * A computer that started as a process does, with no `viewer_open`, on timers
 * the case has faked (step W4). Each dial meets a new home connection.
 */
export interface BootEnds {
  /** The home's end of the latest connection. */
  readonly home: { connected(): boolean };
  /** The computer's end. */
  readonly computer: { connected(): boolean };
  /** When each dial began, on the faked clock. */
  dials(): readonly number[];
  /** While on, every new dial fails as an unreachable address does. */
  unreachable(on: boolean): void;
  /** Cut the link, as a network drop does. */
  drop(): void;
  /** Let `ms` pass on the faked timers, delivering every frame as it goes. */
  wait(ms: number): void;
  /** Stop the computer, as at shutdown, and cut the link. */
  shutdown(): void;
}

/** One way of running a case: in process, or over the wire. */
export interface WireRunner {
  /** `in process` or `over the wire`. */
  readonly name: string;
  /** Connect a fake computer to a fake home. */
  start(options: WireStart): Promise<WireEnds>;
  /** Connect a computer that sends whatever it is handed. */
  startUnchecked(options: WireStart): Promise<UncheckedEnds>;
  /** Start a computer as at boot; over the wire only, where dialing exists. */
  boot?(options: WireStart): Promise<BootEnds>;
}

/** One case, written once and run under both runners. */
export interface WireCase {
  /** What it proves. */
  name: string;
  /** Run it; throw (or fail an `expect`) to fail. */
  run(runner: WireRunner): Promise<void>;
  /** Why the case has no in-process form, when it is about the channel itself. */
  channelOnly?: string;
}

/** What a computer reports, as a case sets it up (step W7). */
export interface WireReport {
  /** Its boot. */
  bootId: string;
  /** Its boot key; {@link wireBootKey} of its boot when not given. */
  bootKey?: string;
  /** The agents' facts it holds (step W11); none, an empty list. */
  facts?: () => { facts: { agentId: string; version: number }[]; factsMore: boolean };
  /** The runtimes it names (W11 PR2), read per status; none or `null`, the test runtime. */
  runtimes?: () => readonly string[] | null;
}

/** A second process of the same computer (step W7). */
export interface WireCopy {
  /** Its boot. */
  bootId: string;
  /** Its boot key; {@link wireBootKey} of its boot when not given. */
  bootKey?: string;
  /** What it names in its `hello`; the first process's list when not given. */
  features?: readonly string[];
  /** `false` for a build from before computers reported themselves. */
  reports?: boolean;
}

/**
 * The boot key a case's computer names for a boot when the case names none:
 * the same for every process of one boot, as one boot's reconnects are.
 *
 * @param bootId - The boot.
 */
export const wireBootKey = (bootId: string): string => `${bootId}${'K'.repeat(17)}`;

/** The home's own pieces, built once per home process (step W7). */
export interface HomeParts {
  /** A new home's view of its computers, on `now` (both clocks), writing to `records`. */
  homeState(now: (() => number) | undefined, records: WireRecordLog): WireHomeState;
  /** A computer's read server over `backing` (step W8). */
  readServer(backing: WireReadBacking): WireReadServer;
  /** A home's forwarding runtime (step W8). */
  forwarding(options: WireForwardingOptions): AgentRuntime;
  /**
   * A home's sync over `state`, sending through `channel`, reading `facts`
   * (step W11), keeping its records on `disk`: the same object across a home
   * restart, as a real home's database is.
   */
  agentsHome(
    disk: object,
    state: WireHomeState,
    channel: () => WireAgentsChannel | null,
    facts: (agentId: string) => WireAgentFacts | null
  ): WireAgentsHome;
  /**
   * A computer process's copies, over a fresh data folder (step W11), reading
   * `runtimes` for the launch facts when given (W11 PR2).
   */
  agentsComputer(runtimes?: WireComputerRuntimes): WireAgentsComputer;
  /** A home's rules copies over `state`, renewed in its status answers (step W10). */
  rulesHome(state: WireHomeState): WireRulesHome;
  /** A computer process's rules copies, on `now` (step W10). */
  rulesComputer(now: (() => number) | undefined): WireRulesComputer;
}

/** One end of a home's connection, in process: what the home's registry closes. */
export interface InProcessEnd {
  readonly computerId: string;
  readonly connected: boolean;
  close(code?: number): void;
}

/** The home's link and the computer's link, as the server builds them. */
export interface InProcessParts extends HomeParts {
  /**
   * The home's link for a computer that proved itself with `hello`, made
   * known to the home's registry as proved, or `null` when the home's record
   * keeps the connection on the chat operations alone.
   */
  homeLink(
    hello: readonly string[],
    home: FakeHome,
    send: (text: string) => boolean,
    role: WireRole,
    state: WireHomeState,
    end: InProcessEnd
  ): {
    readonly agreed: readonly string[];
    readonly featuresFrame: object | null;
    read(inner: string): { kind: string; frame?: unknown };
  } | null;
  /** The home's connection `end` ended. */
  homeClosed(state: WireHomeState, end: InProcessEnd): void;
  /** What a computer whose server serves `served` names in its `hello`, as the real dialer does. */
  computerHello(
    served: readonly string[],
    role: WireRole,
    report: WireReport | null,
    reads?: readonly string[],
    agents?: readonly string[],
    rules?: readonly string[]
  ): readonly string[];
  /**
   * The computer's link, for a connection whose `hello` named `named` under a
   * pin of `role`, handing a status answer's renewals to `rules` (W10).
   */
  computerLink(
    named: readonly string[],
    role: WireRole,
    send: (text: string) => boolean,
    report: WireReport | null,
    rules?: WireRulesComputer
  ): {
    readonly agreed: readonly string[];
    readonly duplicate: boolean;
    read(inner: string): { kind: string; frame?: unknown; launch?: boolean };
    call(
      call: RelayCall,
      send?: (text: string) => boolean,
      signal?: AbortSignal
    ): Promise<WireCallOutcome>;
    closeAll(): void;
  };
}

/** The real ends, as the server builds them on a socket. */
export interface OverWireParts extends HomeParts {
  /** The home's connection on `socket`, experiment on, for the computer `identity` names. */
  home(
    socket: WireSocket,
    home: FakeHome,
    identity: WireIdentity,
    state: WireHomeState
  ): {
    readonly connected: boolean;
    readonly agreedFeatures: readonly string[];
    /** The connection as a forwarding runtime reads through it (step W8). */
    channel(): WireReadChannel;
    /** The connection as the home's sync sends through it (step W11). */
    agents(): WireAgentsChannel;
    /** The connection's control lane, as the home's rules copies go out on it (step W10). */
    rules(): WireRulesChannel;
  };
  /** A new computer process: its dialer, connecting with `connect`. */
  computer(
    connect: () => WireSocket,
    server: FakeComputer,
    now: (() => number) | undefined,
    identity: WireIdentity,
    report: WireReport | null,
    reads?: WireReadServer,
    agents?: Pick<WatchedCopies, 'features' | 'handle'>,
    rules?: WireRulesComputer
  ): {
    readonly connected: boolean;
    readonly agreedFeatures: readonly string[];
    readonly duplicate: boolean;
    call(call: RelayCall, signal?: AbortSignal): Promise<WireCallOutcome>;
    /** Dial, as a `viewer_open` would. */
    open(): void;
    /** Start as at boot: keep the pin connected, with no `viewer_open`. */
    boot(): void;
    /** Stop, as at shutdown. */
    close(): void;
  };
  /** A computer that runs the real handshake, then seals whatever it is handed. */
  rawComputer(
    socket: WireSocket,
    features: readonly string[],
    identity: WireIdentity
  ): { send(frame: unknown): void; readonly received: WireInnerFrame[] };
}

/** Everything {@link wireConformance} needs from the server. */
export interface WireParts {
  inProcess: InProcessParts;
  overWire: OverWireParts;
}

/** The cases every step has added. */
export const WIRE_CASES: readonly WireCase[] = [
  ...HELLO_CASES,
  ...IDENTITY_CASES,
  ...DIAL_CASES,
  ...STATUS_CASES,
  ...INSTANCE_CASES,
  ...READ_CASES,
  ...AGENT_CASES,
  ...LAUNCH_CASES,
  ...RULES_CASES,
];

/**
 * Register every case, each run in process and over the wire.
 *
 * @param parts - The server's real pieces.
 * @param cases - Override for a narrower run; every case by default.
 */
export function wireConformance(parts: WireParts, cases: readonly WireCase[] = WIRE_CASES): void {
  describe('wire conformance (in process and over the wire)', () => {
    for (const wireCase of cases) {
      const overWire = overWireRunner(parts.overWire);
      it(wireCase.name, () =>
        runWireCase(
          wireCase,
          wireCase.channelOnly ? [overWire] : [inProcessRunner(parts.inProcess), overWire]
        )
      );
    }
  });
}

/**
 * Run one case under every runner. A run fails, named by its runner, when the
 * case fails, when it never started its ends, or when it asserted nothing: a
 * case that passes one way and quietly skips or idles the other fails. Every
 * connection a run started is dropped afterwards.
 *
 * @param wireCase - The case.
 * @param runners - The runners, each run in turn.
 */
export async function runWireCase(
  wireCase: WireCase,
  runners: readonly WireRunner[]
): Promise<void> {
  for (const runner of runners) {
    const opened: { drop(): void; stop?(): void }[] = [];
    const watched: WireRunner = {
      name: runner.name,
      start: async (options) => {
        const ends = await runner.start(options);
        opened.push(ends);
        return ends;
      },
      startUnchecked: async (options) => {
        // Counted as started before it resolves, and dropped once it has.
        const slot = { drop: () => undefined as void };
        opened.push(slot);
        const ends = await runner.startUnchecked(options);
        slot.drop = () => {
          ends.drop();
          ends.home.state.stop();
        };
        return ends;
      },
      ...(runner.boot
        ? {
            boot: async (options: WireStart) => {
              const ends = await runner.boot!(options);
              opened.push({ drop: () => ends.shutdown() });
              return ends;
            },
          }
        : {}),
    };
    const assertionsBefore = expect.getState().assertionCalls;
    try {
      await wireCase.run(watched);
    } catch (error) {
      throw new Error(`${runner.name}: ${(error as Error).message}`, { cause: error });
    } finally {
      for (const ends of opened) {
        ends.drop();
        ends.stop?.();
      }
    }
    if (opened.length === 0) {
      throw new Error(`${runner.name}: ${wireCase.name}: the run never started its ends`);
    }
    if (expect.getState().assertionCalls === assertionsBefore) {
      throw new Error(`${runner.name}: ${wireCase.name}: the run asserted nothing`);
    }
  }
}

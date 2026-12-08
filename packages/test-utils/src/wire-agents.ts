/**
 * The agents' facts in the wire suite (spec `space-computer-contract` §5.5,
 * step W11): what a case starts them with, the home's sync and the computer's
 * copies as the server builds them, and the pieces both runners share to join
 * them: the home's requests in process, and a watch on the computer's copies
 * that notes each request and can hold its answers back.
 *
 * @module test-utils/wire-agents
 */
import type { RelayComputerFrame, RelayError } from '@dorkos/shared/session-relay';
import {
  encodeAgentsSyncFrame,
  parseAgentsSyncAnswer,
  type AgentsSyncRequest,
} from '@dorkos/shared/wire/agents';

/** One agent's facts as a case's home holds them. */
export interface WireAgentFacts {
  /** Its name. */
  name: string;
  /** Its `SOUL.md`, if it has one. */
  soul?: string;
  /** The runtime its manifest names; `claude-code` when not given. */
  runtime?: string;
}

/** A computer's runtimes (W11 PR2): what its status names, and its default. */
export interface WireComputerRuntimes {
  /** The types registered on it. */
  registered: readonly string[];
  /** Its default runtime type. */
  defaultType: string;
}

/** What a case starts the agents with. */
export interface WireAgentsStart {
  /** Each agent's facts on the home, by id. */
  facts: Record<string, WireAgentFacts>;
  /** The agents placed on the case's computer at the start. */
  placed?: readonly string[];
  /** `false` for a computer that keeps no copies, so names neither feature. */
  computerKeeps?: boolean;
  /** The computer's runtimes, so it names `agents.sync.launch`; none, it does not. */
  runtimes?: WireComputerRuntimes;
  /** A computer restart keeps its data folder, as a process restart on one machine does. */
  sameDisk?: boolean;
}

/** What the home knows of the runtime that would run an agent on the case's computer. */
export type WireLaunchFacts =
  { known: false; why: string } | { known: true; runtime: string | null; ageMs: number };

/** How one sync or remove ended, as the home's sync says it. */
export interface WireSyncOutcome {
  kind: string;
  reason?: string;
  homePath?: string;
}

/** A request's outcome over the channel. */
export type WireSyncAnswer = { ok: true; body: unknown } | { ok: false; error: RelayError };

/** The home's channel to the computer, as its sync sends through it. */
export interface WireAgentsChannel {
  readonly agreedFeatures: readonly string[];
  syncAgent(request: AgentsSyncRequest): Promise<WireSyncAnswer>;
}

/** The home's sync, as the server builds it over a case's facts. */
export interface WireAgentsHome {
  /** Place an agent on the case's computer, as a person's move does. */
  place(agentId: string): void;
  /** Place an agent on another computer of this home. */
  placeElsewhere(agentId: string): void;
  /** Tell the sync an agent changed, as Mesh does. */
  changed(agentId: string): void;
  /** The home's own sync of one agent (W18's call). */
  sync(agentId: string): Promise<WireSyncOutcome>;
  /** The home's own remove of one agent from the case's computer. */
  remove(agentId: string): Promise<WireSyncOutcome>;
  /** The home's record of the agent's placement. */
  placement(agentId: string): { factsVersion: number; homePath: string | null } | null;
  /** How many times the home recorded answered folders for the agent. */
  pathWrites(agentId: string): number;
  /** What the home keeps of a run from the case's computer naming the agent. */
  claim(agentId: string): string | null;
  /** What the home knows of the runtime that would run the agent there (W11 PR2). */
  launch(agentId: string): WireLaunchFacts;
}

/** The computer's copies, as the server builds them over a fresh folder. */
export interface WireAgentsComputer {
  features(): readonly string[];
  handle(frame: never, emit: (frame: RelayComputerFrame) => void, launch?: boolean): void;
  /** What its status names. */
  facts(): { facts: { agentId: string; version: number }[]; factsMore: boolean };
  /** How many times the agent's copy was written on its data folder. */
  writes(agentId: string): number;
  /** The runtimes registered on it, as its status names them; `null` when the case gave none. */
  runtimes(): readonly string[] | null;
  /** Change the runtimes registered on it. */
  setRuntimes(registered: readonly string[]): void;
  /** A new process of this computer over the same data folder, its copies read back. */
  restart(): Promise<WireAgentsComputer>;
}

/** The copies a case reads: every request handed to them, and answers it can hold back. */
export class WatchedCopies {
  readonly received: AgentsSyncRequest[] = [];
  /** Every answer frame the copies made, in order, as the computer sent it. */
  readonly answers: RelayComputerFrame[] = [];
  private holding = false;
  private readonly held: (() => void)[] = [];
  private readonly working = new Set<Promise<void>>();

  /**
   * Watch the server's copies.
   *
   * @param copies - The server's copies.
   */
  constructor(readonly copies: WireAgentsComputer) {}

  /** The features its copies name. */
  features(): readonly string[] {
    return this.copies.features();
  }

  /** Hand one request to the copies, noting it, and send its answer now or once released. */
  handle(frame: unknown, emit: (frame: RelayComputerFrame) => void, launch?: boolean): void {
    this.received.push((frame as { request: AgentsSyncRequest }).request);
    let done!: () => void;
    const work = new Promise<void>((resolve) => (done = resolve));
    this.working.add(work);
    this.copies.handle(
      frame as never,
      (out) => {
        this.answers.push(out);
        if (this.holding) this.held.push(() => emit(out));
        else emit(out);
        this.working.delete(work);
        done();
      },
      launch
    );
  }

  /** Resolves once every request handed over has been applied (its answer sent or held). */
  idle(): Promise<unknown> {
    return Promise.all([...this.working]);
  }

  /** The version the copies hold for an agent, or `null`. */
  version(agentId: string): number | null {
    return this.copies.facts().facts.find((fact) => fact.agentId === agentId)?.version ?? null;
  }

  /** Hold answers back; turned off, send the held ones in order. */
  hold(on: boolean): void {
    this.holding = on;
    if (!on) for (const send of this.held.splice(0)) send();
  }
}

/** The connection ended before or while a request was open. */
const IN_PROCESS_OFFLINE: RelayError = {
  status: 503,
  code: 'internal',
  message: 'That computer is not connected right now.',
};

/** One in-process connection's sync requests, on the home's side: what the real connection keeps. */
export class InProcessRequests implements WireAgentsChannel {
  private next = 0;
  private readonly open = new Map<
    string,
    { request: AgentsSyncRequest; resolve: (answer: WireSyncAnswer) => void }
  >();

  /**
   * Hold one connection's requests, sent over `send`.
   *
   * @param send - Send one frame's text to the computer; `false` when the connection is down.
   * @param agreed - What the two agreed.
   */
  constructor(
    private readonly send: (text: string) => boolean,
    private readonly agreed: () => readonly string[]
  ) {}

  get agreedFeatures(): readonly string[] {
    return this.agreed();
  }

  syncAgent(request: AgentsSyncRequest): Promise<WireSyncAnswer> {
    const missing = ['agents.sync', 'agents.sync.facts'].find((f) => !this.agreed().includes(f));
    if (missing) {
      return Promise.resolve({
        ok: false,
        error: { status: 501, code: 'needs_update', feature: missing, message: 'Needs an update.' },
      });
    }
    this.next += 1;
    const id = `a${this.next}`;
    const encoded = encodeAgentsSyncFrame(id, request);
    if (!encoded.ok || !this.send(encoded.text)) {
      return Promise.resolve({ ok: false, error: IN_PROCESS_OFFLINE });
    }
    return new Promise((resolve) => this.open.set(id, { request, resolve }));
  }

  /**
   * Take one frame the home's link let through.
   *
   * @param frame - The frame.
   */
  deliver(frame: unknown): void {
    const read = frame as { type?: string; id?: string; body?: unknown; error?: RelayError };
    const waiting = read.id === undefined ? undefined : this.open.get(read.id);
    if (!waiting || (read.type !== 'result' && read.type !== 'error')) return;
    this.open.delete(read.id!);
    if (read.type === 'error') return waiting.resolve({ ok: false, error: read.error! });
    const body = parseAgentsSyncAnswer(waiting.request, read.body, this.agreed());
    waiting.resolve(
      body === null
        ? { ok: false, error: { status: 502, code: 'internal', message: 'Bad answer.' } }
        : { ok: true, body }
    );
  }

  /** The connection ended: every open request fails. */
  closeAll(): void {
    for (const [id, waiting] of [...this.open]) {
      this.open.delete(id);
      waiting.resolve({ ok: false, error: IN_PROCESS_OFFLINE });
    }
  }
}

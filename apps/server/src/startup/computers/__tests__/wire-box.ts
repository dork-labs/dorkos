/**
 * One made-up agent computer for the runner lease's wire cases (spec
 * `space-computer-contract` §9, step W18): the real dialer, runner leases,
 * rules copies and agents' copies, wired as the computer's entry wires them,
 * on clocks of its own. What takes turns is a stand-in, or the real turn taker
 * (`wire-box-taker.ts`) for a case that asks for it.
 */
import { generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ulid } from 'ulidx';
import type { RelayComputerFrame } from '@dorkos/shared/session-relay';
import type { RelayCall } from '@dorkos/shared/session-relay-agent-computer';
import { REMOTE_COMPUTER_MIN_FEATURES } from '@dorkos/shared/wire/features';
import type { PauseConfigFrame } from '@dorkos/shared/wire/pause-config';
import type { TurnRequestFrame, TurnStartRun, WireRunFact } from '@dorkos/shared/wire/turns';
import { Wire } from '@dorkos/test-utils/relay-socket-pair';
import { fakeComputer } from '@dorkos/test-utils/wire-conformance';
import { FakeTurnComputer } from '../../../services/core/hub-relay/__tests__/wire-turns-parts.js';
import { AgentSyncServer } from '../../../services/core/session-relay/agent-sync/agent-sync-server.js';
import { RelayDialer } from '../../../services/core/session-relay/relay-dialer.js';
import type { RelayPin } from '../../../services/core/session-relay/pin-store.js';
import { ComputerRules } from '../../../services/core/session-relay/rules-copy/computer-rules.js';
import { leaseClock } from '../../../services/core/session-relay/runner-lease/lease-clock.js';
import { RunnerLeases } from '../../../services/core/session-relay/runner-lease/runner-leases.js';
import { EMPTY_REPORT } from '../../../services/core/session-relay/wire-clients/status-reporter.js';
import { BoxTaker } from './wire-box-taker.js';

/** The stand-in for what takes turns, with the pause and config answers a home waits for. */
class BoxTurns extends FakeTurnComputer {
  /** The real turn taker, when it serves the turns instead. */
  real?: BoxTaker;

  override features(): readonly string[] {
    return [...super.features(), 'agent.pause'];
  }

  /** Answer one frame: a pause or resume is acknowledged, the rest is the stand-in's. */
  take(
    frame: TurnRequestFrame | PauseConfigFrame,
    emit: (frame: RelayComputerFrame) => void
  ): void {
    const { request } = frame;
    if (request.op === 'agent.pause' || request.op === 'agent.resume') {
      const body = { agentId: request.agentId, paused: request.op === 'agent.pause' };
      emit({ type: 'result', id: frame.id, ok: true, body });
    } else if (request.op !== 'config.changed') {
      if (this.real) this.real.take(frame as TurnRequestFrame, emit);
      else this.handle(frame as TurnRequestFrame, emit);
    }
  }
}

/** An agent's lease that ended on a computer, and when, on the home's steady clock. */
export interface Lapse {
  readonly agentId: string;
  readonly at: number;
}

/** One agent computer. */
export class Box {
  readonly channelId = `box-${ulid().toLowerCase()}`;
  readonly key: KeyObject = generateKeyPairSync('ed25519').privateKey;
  readonly secret = randomBytes(32).toString('base64url');
  bootId = ulid();
  /** How far its wall clock is from the home's. */
  wallOffset = 0;
  /** Each lease that ended here. */
  readonly lapses: Lapse[] = [];
  /** When each start was taken here, on the home's steady clock. */
  readonly startedAt = new Map<string, number>();
  /** While true, it takes no rules copy the home sends. */
  refusesRules = false;
  /** Its data folder, gone once it closes. */
  private readonly folder = mkdtempSync(path.join(tmpdir(), 'dorkos-w18-box-'));
  readonly leases: RunnerLeases;
  readonly rules: ComputerRules;
  readonly turns: BoxTurns;
  private readonly dialer: RelayDialer;
  private readonly over = new Set<string>();
  private bootKey = randomBytes(32).toString('base64url');
  private wire: Wire | null = null;
  /** Its boot-time clock: what it read at `at` on the home's, and how fast it runs since. */
  private boot = { read: 1_000, at: performance.now(), rate: 1 };
  private reachable = true;

  /**
   * Compose the computer.
   *
   * @param pin - What it pinned of its home.
   * @param accept - The home takes its socket.
   * @param realTaker - Take turns with the real turn taker.
   */
  constructor(
    pin: (box: Box) => RelayPin,
    private readonly accept: (box: Box, socket: Wire['hub']) => void,
    realTaker = false
  ) {
    const folder = this.folder;
    const steady = () => this.steady();
    const wall = () => Date.now() + this.wallOffset;
    const agents = new AgentSyncServer(() => folder);
    const leases = new RunnerLeases({ clock: leaseClock({ boot: steady, steady, wall }, false) });
    const pinned = pin(this);
    const rules = new ComputerRules({
      pin: () => ({ hubKey: pinned.hubKey, computerId: pinned.computerId }),
      agents,
      leases,
      disk: { write: async () => {}, remove: async () => {} },
      landed: () => !this.refusesRules,
      steady,
    });
    agents.useRuntimes({
      registered: () => ['claude-code'],
      defaultType: () => 'claude-code',
    });
    agents.useLeases({
      releaseIfIdle: async (agentId) => {
        if (rules.holdsCopyOf(agentId)) return false;
        leases.release(agentId);
        return true;
      },
    });
    leases.onLapse((agentId) => {
      rules.dropAgent(agentId);
      this.lapses.push({ agentId, at: performance.now() });
    });
    this.leases = leases;
    this.rules = rules;
    this.turns = new BoxTurns(rules);
    if (realTaker) this.turns.real = new BoxTaker(rules, (fact) => this.fact(fact));
    const taker = this.turns.real;
    this.dialer = new RelayDialer({
      readPin: () => pinned,
      ownerExists: () => true,
      computerKey: () => this.key,
      appVersion: '0.163.0',
      // What it calls its home with is named beside what it serves; an agent computer names no chat feature.
      server: fakeComputer([...REMOTE_COMPUTER_MIN_FEATURES, 'tools.call.marks']),
      agents,
      rules,
      leases,
      turns: {
        features: () => this.turns.features(),
        handle: (frame, emit) => {
          this.turns.take(frame, emit);
          for (const { run } of this.turns.started()) {
            if (!this.startedAt.has(run.runId)) this.startedAt.set(run.runId, performance.now());
          }
        },
      },
      connect: () => this.connect(),
      now: wall,
      random: () => 0,
      report: () => ({
        ...(taker ? { onChange: (listener) => taker.turns.onChange(listener) } : {}),
        bootId: () => this.bootId,
        bootKey: () => this.bootKey,
        runs: () => ({
          ...EMPTY_REPORT,
          ...agents.facts(),
          runtimes: [{ type: 'claude-code' }],
          held: this.starts()
            .filter(({ run }) => !this.over.has(run.runId))
            .map(({ run }) => ({ runId: run.runId, rulesVersion: 1 })),
          ...taker?.taker.status(),
        }),
      }),
    });
  }

  /** Dial the home, and keep dialling it. */
  up(): void {
    this.dialer.keepUp();
  }

  /** From now on its own clock runs at `rate` beside the home's, with no jump. */
  runClockAt(rate: number): void {
    this.boot = { read: this.steady(), at: performance.now(), rate };
  }

  private steady(): number {
    return this.boot.read + (performance.now() - this.boot.at) * this.boot.rate;
  }

  /** Cut the link: both ends hear it, and no dial gets through until {@link Box.back}. */
  cut(): void {
    this.reachable = false;
    this.wire?.drop();
  }

  /** It restarts: another boot, which holds none of the turns it took and owes nothing. */
  restart(): void {
    this.bootId = ulid();
    this.bootKey = randomBytes(32).toString('base64url');
    this.turns.forget();
    this.wire?.drop();
  }

  /** The network is back: the next dial gets through. */
  back(): void {
    this.reachable = true;
  }

  /** Stop dialling, and delete its folder. */
  close(): void {
    this.dialer.close();
    rmSync(this.folder, { recursive: true, force: true });
  }

  /** Whether its connection to the home is open and proved. */
  get connected(): boolean {
    return this.dialer.connected;
  }

  /** Every start it took, oldest first. */
  starts(): readonly TurnStartRun[] {
    return this.turns.started();
  }

  /** Whether it took this run. */
  ran(runId: string): boolean {
    return this.starts().some(({ run }) => run.runId === runId);
  }

  /** Deliver what is in flight; whether anything was. */
  pump(): boolean {
    const moved = (this.wire?.queue.length ?? 0) > 0;
    this.wire?.pump();
    return moved;
  }

  /** Make one call to the home. */
  call(call: RelayCall) {
    return this.dialer.call(call);
  }

  /** Report one fact of a run. */
  fact(fact: WireRunFact) {
    if (fact.kind === 'ended') this.over.add(fact.runId);
    return this.call({ op: 'run.fact', id: ulid(), bootId: this.bootId, fact } as RelayCall);
  }

  /** Report a background item a run left going. */
  background(run: { runId: string; agentId: string }, backgroundWorkId: string) {
    const record = {
      kind: 'background_work_registered',
      actor: { kind: 'agent', agentId: run.agentId },
      at: Date.now(),
      runId: run.runId,
      backgroundWorkId,
      workKind: 'bash',
      label: 'Build',
      startedAt: Date.now(),
    };
    return this.call({
      op: 'records.put',
      id: ulid(),
      bootId: this.bootId,
      record,
    } as RelayCall);
  }

  private connect() {
    const wire = new Wire();
    this.wire = wire;
    if (this.reachable) {
      this.accept(this, wire.hub);
      wire.queue.push(() => wire.computer.fire('open'));
    } else {
      wire.queue.push(() => {
        wire.computer.fire('error', new Error('connect ENETUNREACH'));
        wire.computer.lose();
      });
    }
    return wire.computer;
  }
}

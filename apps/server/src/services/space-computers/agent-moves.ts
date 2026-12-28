/**
 * Moving an agent to another computer (spec `space-computer-contract` §9, step
 * W18): a person asks, the old computer gives the agent up, and only then does
 * the agent run anywhere else.
 *
 * | Phase | Entered | Left |
 * | --- | --- | --- |
 * | `draining` | a person asked, the agent idle, no other move draining | the home's view of the old computer's runner lease ended, or that computer said it gave the lease up |
 * | `placed` | the placement names the new computer | that computer's own status names the lease |
 * | `done` | the agent's waiting runs go | |
 *
 * - **One runner at a time.** The placement changes only when no lease of the
 *   old computer is left in the home's view, and the grants read the placement,
 *   so two computers are never granted one agent.
 * - **The old computer's word ends the wait early only when it answers this move**:
 *   the remove this move sent, on the live connection, from the boot this
 *   process last granted the lease. No other word does, nor any after a home
 *   restart: then the whole view is waited.
 * - **From the first write the agent is not synced to the old computer**: its
 *   folders there are forgotten in the same transaction as the move's row, so
 *   nothing more from that computer counts as the agent's.
 * - **Each step is a compare-and-set in one transaction with its audit row**, so
 *   a status, a tick and a restarted home take it once.
 * - **From or to the home** nothing needs draining on the home: a move from it
 *   is refused while the agent has any work there, and places at once; a move to
 *   it is done when the old computer has given the agent up.
 * - **A move whose new computer never named the lease** (it is away, or gone) is
 *   closed by the next move a person asks for, which starts from that computer.
 *
 * Everything outside this domain comes through {@link AgentMovePorts}, which
 * startup gives (`startup/space-computers.ts`).
 *
 * @module services/space-computers/agent-moves
 */
import { RUNNER_LEASE_MAX_AGENTS } from '@dorkos/shared/wire/status';
import type { HomeRunnerLeases } from '../core/hub-relay/runner-lease/home-runner-leases.js';
import type { AgentMove, MoveStore } from './move-store.js';
import type { PlacementSync } from './placement-sync.js';
import type { SpaceComputerRecord } from './record-store.js';

/** Why a move was refused. */
export type MoveRefusal =
  'off' | 'no_computer' | 'no_agent' | 'already_there' | 'moving' | 'busy' | 'full';

/** What a step of a move was, for its audit row. */
export type MoveEvent =
  | { readonly kind: 'asked' }
  /** The placement changed; `releasedBy` is the boot that gave the lease up early, if one did. */
  | { readonly kind: 'placed'; readonly releasedBy: string | null }
  /** `superseded` when a new move closed it before its computer named the lease. */
  | { readonly kind: 'done'; readonly superseded: boolean };

/** What a move reads and does outside its own rows. */
export interface AgentMovePorts {
  readonly moves: MoveStore;
  readonly placements: Pick<
    PlacementSync,
    'placement' | 'placedOn' | 'place' | 'unplace' | 'leaving' | 'leaseBoot'
  >;
  readonly computers: {
    get(hostId: string): SpaceComputerRecord | undefined;
    /** The home's own record's id. */
    home(): string | undefined;
  };
  readonly leases: Pick<HomeRunnerLeases, 'out' | 'grantedTo' | 'end' | 'ensureAfterBoot'>;
  /** Whether this home lets agents run on other computers now. */
  enabled(): boolean;
  /** Whether the home knows the agent. */
  known(agentId: string): boolean;
  /** Whether a run of the agent is live, on any computer. */
  running(agentId: string): boolean;
  /** Whether the home itself still holds work of the agent: words in line, a launch, background work. */
  worksHere(agentId: string): boolean;
  /** Drop every rules copy of the agent on a computer; never rejects. */
  dropCopies(hostId: string, agentId: string): Promise<void>;
  /**
   * Send the computer the agent's remove, and wait for its answer: the boot
   * that gave up the lease with it, or `null`. Never rejects.
   */
  remove(hostId: string, agentId: string): Promise<string | null>;
  /** Send the agent to the computer it is now placed on. */
  sync(hostId: string, agentId: string): void;
  /** Whether the computer's latest status names the agent's lease. */
  leaseNamed(hostId: string, agentId: string): boolean;
  /** Make every start that waits on a move due now. */
  wakeStarts(): void;
  /** One transaction over the moves, the placements and the audit log. */
  transaction<T>(work: () => T): T;
  /** Record one step. */
  /** Write a step's row; throws when it can't, which takes the step back. */
  audit(move: AgentMove, event: MoveEvent): void;
  /** The account id of the person whose request this is. */
  person(): string;
  /** A step threw; the next tick takes it again. */
  failed(error: unknown): void;
  /** Record a refused ask. */
  refused(ask: MoveAsk, fromHostId: string | null, why: MoveRefusal): void;
}

/** What a person asked for. */
export interface MoveAsk {
  readonly agentId: string;
  /** The computer the agent goes to; the home's own record for the home. */
  readonly hostId: string;
}

/** Whether a move was taken. */
export type MoveAnswer =
  | { readonly ok: true; readonly move: AgentMove }
  | { readonly ok: false; readonly why: MoveRefusal };

/** The agents' moves on this home. */
export class AgentMoves {
  /** Moves whose copies are being dropped and whose remove is out: one at a time each. */
  private readonly releasing = new Set<string>();

  /**
   * Run the moves over their ports.
   *
   * @param ports - See {@link AgentMovePorts}.
   */
  constructor(private readonly ports: AgentMovePorts) {}

  /**
   * Count, after this home restarted, each lease an open move waits on for one
   * full length again, whatever was saved about it, and go on with every move.
   */
  resume(): void {
    for (const move of this.ports.moves.allOpen()) {
      if (move.phase !== 'draining') continue;
      const bootId = this.ports.placements.leaseBoot(move.agentId);
      this.ports.leases.ensureAfterBoot(move.fromHostId, move.agentId, bootId);
    }
    this.tick();
  }

  /**
   * Whether the home knows the agent.
   *
   * @param agentId - The agent.
   */
  knows(agentId: string): boolean {
    return this.ports.known(agentId);
  }

  /**
   * Where an agent runs, with its open move: the home when it is placed nowhere.
   *
   * @param agentId - The agent.
   */
  where(agentId: string): { hostId: string | undefined; move: AgentMove | undefined } {
    const { placements, computers, moves } = this.ports;
    return {
      hostId: placements.placement(agentId)?.hostId ?? computers.home(),
      move: moves.open(agentId),
    };
  }

  /**
   * A person asks for an agent to run on a computer. Refused, or recorded with
   * its first step taken, in one transaction with every check.
   *
   * @param ask - The agent and the computer.
   */
  ask(ask: MoveAsk): MoveAnswer {
    const { ports } = this;
    const answer = ports.transaction<MoveAnswer>(() => {
      const { hostId: from } = this.where(ask.agentId);
      const why = this.refusal(ask, from);
      if (why !== null || from === undefined) {
        ports.refused(ask, from ?? null, why ?? 'no_computer');
        return { ok: false, why: why ?? 'no_computer' };
      }
      const open = ports.moves.open(ask.agentId);
      if (open && ports.moves.done(open.id)) {
        ports.audit(open, { kind: 'done', superseded: true });
      }
      const move = ports.moves.begin({
        agentId: ask.agentId,
        fromHostId: from,
        toHostId: ask.hostId,
        askedBy: ports.person(),
      });
      ports.audit(move, { kind: 'asked' });
      // From here nothing the old computer says counts as the agent's.
      if (from !== ports.computers.home()) ports.placements.leaving(from, ask.agentId);
      return { ok: true, move };
    });
    if (answer.ok) this.advance(answer.move.id);
    return answer;
  }

  /** Take every step an open move can take now: on a status, and on a timer. */
  tick(): void {
    for (const move of this.ports.moves.allOpen()) this.advance(move.id);
  }

  /** The next step of one open move, if it can be taken now. Never throws. */
  private advance(id: string): void {
    try {
      this.step(id);
    } catch (error) {
      this.ports.failed(error);
    }
  }

  private step(id: string): void {
    const { ports } = this;
    const move = ports.moves.allOpen().find((one) => one.id === id);
    if (move?.phase === 'draining') {
      const fromHome = move.fromHostId === ports.computers.home();
      if (fromHome || !ports.leases.out(move.fromHostId, move.agentId)) this.flip(move, null);
      else void this.release(move);
    } else if (move && ports.leaseNamed(move.toHostId, move.agentId)) {
      ports.transaction(() => {
        if (!ports.moves.done(move.id)) return;
        ports.audit(move, { kind: 'done', superseded: false });
        ports.wakeStarts();
      });
    }
  }

  /** Drop the agent's copies on the old computer, then ask it to give the agent up. */
  private async release(move: AgentMove): Promise<void> {
    if (this.releasing.has(move.id)) return;
    this.releasing.add(move.id);
    try {
      const { ports } = this;
      const { fromHostId, agentId } = move;
      await ports.dropCopies(fromHostId, agentId);
      const bootId = await ports.remove(fromHostId, agentId);
      // Only the boot this process last granted the lease can say it is over.
      if (bootId === null || !ports.leases.grantedTo(fromHostId, agentId, bootId)) return;
      if (ports.moves.open(agentId)?.id !== move.id) return;
      ports.leases.end(fromHostId, agentId);
      this.flip(move, bootId);
    } catch (error) {
      this.ports.failed(error);
    } finally {
      this.releasing.delete(move.id);
    }
  }

  /** `draining` → `placed`: the placement names the new computer from now on. */
  private flip(move: AgentMove, releasedBy: string | null): void {
    const { ports } = this;
    const { agentId, toHostId } = move;
    const home = toHostId === ports.computers.home();
    const flipped = ports.transaction(() => {
      if (!ports.moves.placed(move.id)) return false;
      if (home) ports.placements.unplace(agentId);
      else ports.placements.place(agentId, toHostId);
      ports.audit(move, { kind: 'placed', releasedBy });
      if (home && ports.moves.done(move.id)) {
        ports.audit(move, { kind: 'done', superseded: false });
        ports.wakeStarts();
      }
      return true;
    });
    if (flipped && !home) ports.sync(toHostId, agentId);
  }

  private refusal(ask: MoveAsk, from: string | undefined): MoveRefusal | null {
    const { ports } = this;
    const home = ports.computers.home();
    const to = ports.computers.get(ask.hostId);
    if (!ports.enabled()) return 'off';
    if (!to || to.unlinkedAt !== null) return 'no_computer';
    if (!ports.known(ask.agentId)) return 'no_agent';
    if (ports.moves.open(ask.agentId)?.phase === 'draining') return 'moving';
    if (from === ask.hostId) return 'already_there';
    if (ports.running(ask.agentId)) return 'busy';
    if (from === home && ports.worksHere(ask.agentId)) return 'busy';
    if (ask.hostId !== home && this.agentsBoundFor(ask.hostId) >= RUNNER_LEASE_MAX_AGENTS) {
      return 'full';
    }
    return null;
  }

  /** The agents on a computer, with those on their way to it. */
  private agentsBoundFor(hostId: string): number {
    const { placements, moves } = this.ports;
    return placements.placedOn(hostId).length + moves.drainingInto(hostId);
  }
}

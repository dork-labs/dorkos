/**
 * The lease of each run on another computer, as the home counts it (spec
 * `space-computer-contract` §6.5; step W15). Security signed this rule.
 *
 * - **On the home's steady clock, in memory.** A remote run's lease ends one
 *   full length (the copy's life plus the
 *   silence timeout) after the moment the home sent its start or the status
 *   that renewed it arrived. No wall-clock time is compared with the clock
 *   now, so a clock that jumps on either side moves no lease.
 * - **Its owner** is the computer's boot, `host:<hostId>:<bootId>`
 *   (`remoteRunOwner`), written on the run when it moves to `starting`.
 *   `lease_until` is never relied on for a remote run.
 * - **After the home restarts**, every remote run it finds live is counted a
 *   full length from the home's boot, whatever was saved
 *   ({@link RemoteLeases.ensure}); the home's boot recovery skips runs a
 *   computer owns (`selectForeignExpired`).
 *
 * - **Each send is its own.** Every {@link RemoteLeases.lease} names a new
 *   send, so an answer to an earlier send of the same run, to the same
 *   computer boot, can tell it is no longer the current one
 *   ({@link RemoteLeases.isCurrentSend}). The run's owner cannot: a second
 *   send to the same boot writes the same owner.
 *
 * What ends a lapsed run (`lost_contact`) is the lost-contact pass, which
 * reads {@link RemoteLeases.holds}.
 *
 * @module services/runs/remote-runs/remote-lease
 */
import { RULES_COPY_MAX_LIFE_MS } from '@dorkos/shared/wire/rules';

/** How long the home waits without hearing from a computer before it counts it away (§4.5). */
const REMOTE_SILENCE_MS = 90_000;

/** One remote run's lease: the copy's life plus the silence timeout. */
const REMOTE_RUN_LEASE_MS = RULES_COPY_MAX_LIFE_MS + REMOTE_SILENCE_MS;

/** Most runs back in line remembered as held; past it the oldest is forgotten. */
const MAX_HELD = 1_000;

/** Every remote run's lease, on one steady clock. */
export class RemoteLeases {
  private readonly ends = new Map<string, number>();
  /** Each leased run's current send. */
  private readonly sends = new Map<string, number>();
  /** Runs put back in line while a computer's boot held them, by that owner (W17). */
  private readonly held = new Map<string, string>();
  /** Each run's last send, and how far it is (W20). Kept while the run waits in line. */
  private readonly lastSends = new Map<
    string,
    { send: number; at: 'built_here' | 'on_its_way' | 'over'; since: number }
  >();
  private lastSend = 0;

  /**
   * Count leases on a steady clock.
   *
   * @param steady - The home's steady clock; `performance.now` by default.
   */
  constructor(private readonly steady: () => number = () => performance.now()) {}

  /**
   * Lease a run whose start is being sent, from now: a new send of it.
   *
   * @param runId - The run.
   * @returns The send, which {@link isCurrentSend} checks its answer against.
   */
  lease(runId: string): number {
    // A new send: whatever an earlier boot held of this run no longer counts (W17).
    this.held.delete(runId);
    this.ends.set(runId, this.steady() + REMOTE_RUN_LEASE_MS);
    const send = ++this.lastSend;
    this.sends.set(runId, send);
    this.lastSends.set(runId, { send, at: 'on_its_way', since: this.steady() });
    return send;
  }

  /**
   * This home still builds what a send carries: until {@link left}, its
   * computer has not been asked, so a status that does not name the run says
   * nothing about it (W20).
   *
   * @param runId - The run.
   * @param send - What {@link lease} returned for it.
   */
  building(runId: string, send: number): void {
    this.sendIs(runId, send, 'built_here');
  }

  /**
   * The send's start leaves the home now.
   *
   * @param runId - The run.
   * @param send - What {@link lease} returned for it.
   */
  left(runId: string, send: number): void {
    this.sendIs(runId, send, 'on_its_way');
  }

  /**
   * Whether this process is still building the run's current send.
   *
   * @param runId - The run.
   */
  isBuilding(runId: string): boolean {
    const last = this.lastSends.get(runId);
    return last?.at === 'built_here' && this.isCurrentSend(runId, last.send);
  }

  /**
   * The computer answered this send, or its connection ended: nothing of it is
   * still on its way (W20). The computer's status may put the run back in line
   * first, so this holds after its lease is dropped too.
   *
   * @param runId - The run.
   * @param send - What {@link lease} returned for it.
   */
  settle(runId: string, send: number): void {
    this.sendIs(runId, send, 'over');
  }

  /**
   * Whether the run's last send is known to be over: it was answered, or its
   * rules copy has run out since the run last counted as sent, and no start is
   * taken without one. False when this process does not know: an earlier
   * start could still arrive.
   *
   * @param runId - The run.
   */
  isSettled(runId: string): boolean {
    const last = this.lastSends.get(runId);
    if (last?.at !== 'on_its_way') return last?.at === 'over';
    return !this.sends.has(runId) && this.steady() - last.since >= REMOTE_RUN_LEASE_MS;
  }

  /**
   * Whether `send` is still the run's current send: no later send leased it,
   * and nothing dropped its lease since.
   *
   * @param runId - The run.
   * @param send - What {@link lease} returned for the send being answered.
   */
  isCurrentSend(runId: string, send: number): boolean {
    return this.sends.get(runId) === send;
  }

  /**
   * The run's current send, or `undefined` when this process holds none (it
   * was never sent from here, or its lease was dropped). A stop or an answer
   * reads it before it goes and after it is answered, so an answer that comes
   * after the run was sent again writes nothing (W16).
   *
   * @param runId - The run.
   */
  currentSend(runId: string): number | undefined {
    return this.sends.get(runId);
  }

  /**
   * Renew the leases of runs a status shows the computer in contact about,
   * from when it arrived. The caller names only runs the computer's own boot
   * owns: those this home sent, and those that boot opened by itself (W17).
   *
   * @param runIds - The runs.
   * @param arrivedAt - When the status arrived, on the steady clock; now by default.
   */
  renew(runIds: readonly string[], arrivedAt: number = this.steady()): void {
    for (const runId of runIds) this.ends.set(runId, arrivedAt + REMOTE_RUN_LEASE_MS);
  }

  /**
   * The home-restart rule: a live remote run this process has no lease for
   * (the home restarted since it was sent) is leased one full length from the
   * home's boot, never from a saved time. A run already leased keeps its lease.
   *
   * @param runId - The live run a computer owns.
   * @param bootAt - When this process started, on the steady clock; its origin by default.
   */
  ensure(runId: string, bootAt = 0): void {
    if (!this.ends.has(runId)) this.ends.set(runId, bootAt + REMOTE_RUN_LEASE_MS);
  }

  /**
   * Whether the run's lease still holds now.
   *
   * @param runId - The run.
   */
  holds(runId: string): boolean {
    const end = this.ends.get(runId);
    return end !== undefined && this.steady() < end;
  }

  /**
   * Forget every lease but the live runs' (the lost-contact pass, each time),
   * so no path that ends a run can leave its lease behind.
   *
   * @param live - The live runs a computer owns.
   */
  prune(live: ReadonlySet<string>): void {
    for (const runId of this.ends.keys()) if (!live.has(runId)) this.drop(runId);
  }

  /**
   * A `starting` run went back in line because its computer's runtime opened
   * a turn of its own in the chat (W17, O8): that boot had accepted it, so it
   * may still report the run's start before the home sends it again. So may
   * one whose start was on its way when a status that did not name it came.
   *
   * @param runId - The run, now `queued`.
   * @param owner - The boot that held it, `host:<hostId>:<bootId>`.
   */
  keepHeld(runId: string, owner: string): void {
    this.held.set(runId, owner);
    if (this.held.size > MAX_HELD) this.held.delete([...this.held.keys()][0]!);
  }

  /**
   * Take a run's held mark when `owner` is the boot that held it and no start
   * has gone out for it since ({@link lease} clears the mark). Taken once.
   *
   * @param runId - The run.
   * @param owner - The boot a `started` fact came from.
   * @returns Whether that boot still holds it.
   */
  takeHeld(runId: string, owner: string): boolean {
    if (this.held.get(runId) !== owner) return false;
    this.held.delete(runId);
    return true;
  }

  /**
   * The run ended or went back in line: it holds no lease.
   *
   * @param runId - The run.
   */
  drop(runId: string): void {
    // Its copy was renewed until now at the latest, so its life is counted from here.
    const last = this.lastSends.get(runId);
    if (last && this.sends.has(runId)) last.since = this.steady();
    this.ends.delete(runId);
    this.sends.delete(runId);
  }

  /**
   * The run will never be sent again: nothing of it is kept.
   *
   * @param runId - The run.
   */
  forget(runId: string): void {
    this.drop(runId);
    this.lastSends.delete(runId);
  }

  /** Note how far a send is, unless a later one replaced it. */
  private sendIs(runId: string, send: number, at: 'built_here' | 'on_its_way' | 'over'): void {
    const last = this.lastSends.get(runId);
    if (last?.send === send) last.at = at;
  }
}

/** This home's leases of remote runs: the status handler renews them, the hand-over takes them. */
export const remoteRunLeases = new RemoteLeases();

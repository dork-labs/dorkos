/**
 * The release wakes of the computer waits (spec `space-computer-contract`
 * §6.4; step W15). A run bound for another computer that waits
 * `computer_away`, `computer_not_ready` or `computer_busy` is released the
 * moment its computer can take it: its first status after it is back, a
 * hello that names the minimum feature set, a status that says its outbox
 * drained, a status that newly names an agent's runner lease (`moving`, W18).
 * (`bound_elsewhere` is released only by a move, `agent-moves.ts`.) Each release
 * wakes the waiting starts at once, as a lifted pause does for `paused`
 * (`effects.wakeAllStarts`), so a run goes when its reason clears and not at
 * its next backoff.
 *
 * Only a change for the better wakes: a computer whose state still makes runs
 * wait wakes nothing, so a steady status every 30 seconds costs nothing.
 *
 * @module services/runs/remote-runs/remote-waits
 */
import { remoteComputerWait, type RemoteComputerState } from './remote-admission.js';

/** Wakes the starts that wait on a computer when it can take them. */
export class RemoteWaitWaker {
  private readonly waits = new Map<string, ReturnType<typeof remoteComputerWait>>();
  private readonly named = new Map<string, ReadonlySet<string>>();

  /**
   * Wake through one function.
   *
   * @param wake - Make every waiting start due now (`effects.wakeAllStarts`).
   */
  constructor(private readonly wake: () => void) {}

  /**
   * A computer's state as the home knows it now (after its status, a hello or
   * the loss of its presence). Wakes when it can take runs it could not
   * before, or the home sees it for the first time in this process.
   *
   * @param computerId - The computer.
   * @param state - Its state now.
   */
  noteState(computerId: string, state: RemoteComputerState): void {
    const now = remoteComputerWait(state);
    const known = this.waits.has(computerId);
    const before = this.waits.get(computerId);
    this.waits.set(computerId, now);
    if (now === null && (!known || before !== null)) this.wake();
  }

  /**
   * The runner leases a computer's status just named. Wakes when it names an
   * agent's lease its last one did not: that agent's runs may go there now.
   *
   * @param computerId - The computer.
   * @param held - The agents whose lease it says it holds.
   */
  noteLeases(computerId: string, held: ReadonlySet<string>): void {
    const before = this.named.get(computerId);
    this.named.set(computerId, held);
    if ([...held].some((agentId) => !before?.has(agentId))) this.wake();
  }
}

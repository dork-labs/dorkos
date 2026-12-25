/** One Codex controller's live tool facts and its existing stream delivery edge. */
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import type { CapabilityHoldSession } from '../../../core/capabilities/capability-approval-hold.js';
import type { RuntimeToolTurnFacts } from '../../../core/connections-lease/index.js';
import { endToolsOnLeaseLoss } from '../../connectors/open-connector-turn.js';
import type { ChosenModeRead } from '../../shared/policy/turn-chosen-mode.js';

/** Batch delivery into the transport's existing single-consumer event queue. */
export type CodexToolEventDelivery = (events: StreamEvent[]) => void;

/** Transient adapter facts, owned by one controller rather than the session registry. */
export class CodexToolTurnContext {
  private delivery: CodexToolEventDelivery | undefined;
  private closed = false;
  private readonly toolLifetime = new AbortController();
  private readonly signal: AbortSignal;
  private readonly session: CapabilityHoldSession = {
    eventQueue: [],
    eventQueueNotify: () => {
      const events = this.session.eventQueue.splice(0);
      if (!this.closed && this.isCurrent() && !this.signal.aborted) this.delivery?.(events);
    },
  };

  /** Bind facts to this exact prepared turn and its cancellation lifetime. */
  constructor(
    private readonly isCurrent: () => boolean,
    private readonly modes: () =>
      Pick<RuntimeToolTurnFacts, 'effectiveMode' | 'chosenMode' | 'unattended'> | undefined,
    signal: AbortSignal
  ) {
    this.signal = AbortSignal.any([signal, this.toolLifetime.signal]);
  }

  /** Attach/detach the existing transport queue, never an additional drain consumer. */
  setDelivery(delivery: CodexToolEventDelivery | undefined): void {
    this.delivery = this.closed || this.signal.aborted ? undefined : delivery;
    if (!this.delivery) {
      this.toolLifetime.abort();
      this.session.eventQueue.splice(0);
    }
  }

  /** Read applied facts; a prepared or retired turn without a live sink cannot hold a card. */
  read(): RuntimeToolTurnFacts | undefined {
    if (this.closed || !this.delivery || !this.isCurrent() || this.signal.aborted) return undefined;
    // No rules object for the turn: every call is refused.
    const modes = this.modes();
    if (!modes) return undefined;
    return {
      ...modes,
      // Codex has no person-only Never ask selector. Its native inability to ask is distinct.
      neverAsks: false,
      session: this.session,
      signal: this.signal,
    };
  }

  /** Whether this turn still runs: current, not stopped, not retired. */
  isOpen(): boolean {
    return !this.closed && this.isCurrent() && !this.signal.aborted;
  }

  /** Aborts when this turn is stopped or retired. */
  get ended(): AbortSignal {
    return this.signal;
  }

  /** Aborts when this turn is retired: its stream has ended, after any stop. */
  get retired(): AbortSignal {
    return this.toolLifetime.signal;
  }

  /** Show `events` in this turn while it still runs (a notice DorkOS adds). */
  notify(events: StreamEvent[]): void {
    if (this.isOpen()) this.delivery?.(events);
  }

  /** Retire facts and discard buffered cards before any asynchronous teardown. */
  close(): void {
    this.closed = true;
    this.setDelivery(undefined);
  }

  /** The binding's lease was lost mid-turn: end the tools, so a held call ends (C10-5c). */
  readonly leaseLost = endToolsOnLeaseLoss('[CodexRuntime]', () => this.close());
}

/**
 * The modes a Codex turn's tools are read at, and whether nobody is there to answer an
 * ask in it (`unattendedApprovals` or `unattended`: a scheduled run or an event's turn),
 * so a held DorkOS tool answers at once (C10-5b).
 *
 * `undefined` when the turn had no rules object, so every call is refused.
 *
 * @param effectiveMode - The mode the turn actually runs at.
 * @param chosen - The mode chosen within the agent's own bounds, read from the rules object.
 * @param opts - The send's options.
 */
export function codexToolTurnModes(
  effectiveMode: string | undefined,
  chosen: ChosenModeRead,
  opts: Pick<MessageOpts, 'unattended' | 'unattendedApprovals'> | undefined
): Pick<RuntimeToolTurnFacts, 'effectiveMode' | 'chosenMode' | 'unattended'> | undefined {
  if (chosen === undefined) return undefined;
  return {
    effectiveMode,
    chosenMode: chosen.chosenMode,
    unattended: opts?.unattended === true || opts?.unattendedApprovals === true,
  };
}

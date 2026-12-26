/** Own context taken by a dispatch until the actual runtime invocation. */
import { randomUUID } from 'node:crypto';
import type { AdditionalContext } from '@dorkos/shared/additional-context';
import type { StreamEvent } from '@dorkos/shared/types';
import { holdStagedContext, takeStagedContext } from '../staged-context-store.js';
import type { TriggerTurnOpts } from '../trigger-turn.js';
import { takeContextWarningForTurn } from '../agent-compaction/context-warning-for-turn.js';
import { agentPathOfTurn } from '../agent-compaction/compaction-permission.js';
import { turnAgentOf } from '@dorkos/shared/agent-facts';
import { takeNewSinceForTurn } from '../new-since/turn-note.js';
import { restoreContextWarning } from '../agent-compaction/context-warning.js';
import { restoreTurnCutoff, takeTurnCutoff } from '../turn-cutoff/turn-cutoff.js';
import { restoreTimersStopped, type takeTimersStopped } from '../turn-cutoff/timers-stopped.js';
import {
  restoreBackgroundStopped,
  takeStoppedNotesForTurn,
  type takeBackgroundStoppedForTurn,
} from '../turn-cutoff/background-stopped.js';
import { wordsNeverSent } from './turn-not-started.js';
import { uiTurnFacts } from '../browser-seat/ui-turn-facts.js';

interface CleanupOwner {
  sessionId: string;
  turnKey: () => string;
  release: () => void;
  endSpan: () => void;
}

/** Restore taken notes once before an effect, or after a positive no-effect hold. */
export class DispatchContextCleanup {
  owedWarning: number | null = null;
  owedCutoff: ReturnType<typeof takeTurnCutoff> = null;
  owedTimers: ReturnType<typeof takeTimersStopped> = null;
  owedBackground: ReturnType<typeof takeBackgroundStoppedForTurn> = null;
  settleNewSince: (delivered?: boolean) => void = () => {};
  runtimeAttempted = false;
  private staged: ReturnType<typeof takeStagedContext> = [];
  private cleaned = false;

  constructor(private readonly owner: CleanupOwner) {}

  /** Keep warning, cutoff, stopped-work and catch-up notes until the attempt is handed off. */
  async takeNotes(bag: AdditionalContext, opts: TriggerTurnOpts): Promise<void> {
    const key = this.owner.turnKey();
    const { cwd } = opts;
    this.owedWarning = await takeContextWarningForTurn(
      bag,
      key,
      opts.deps.getCapabilities(),
      agentPathOfTurn(cwd, turnAgentOf(opts))
    );
    this.owedCutoff = takeTurnCutoff(key);
    if (this.owedCutoff !== null)
      bag.push({ kind: 'turn_cutoff', scope: 'per-turn', data: this.owedCutoff });
    // The stopped timers (DOR-3755), and that a person stopped all its background work since
    // (DOR-3844): each in its own slot, so a cutoff owed beside them still rides too.
    const stopped = takeStoppedNotesForTurn(bag, key);
    this.owedTimers = stopped.owedTimers;
    this.owedBackground = stopped.owedBackground;
    this.settleNewSince = await takeNewSinceForTurn(bag, cwd, opts);
  }

  /**
   * Destructively take the real staged notes into this dispatch's context.
   *
   * @param bag - The dispatch's context.
   * @param at - Where in `bag` they go, so a late take keeps the notes' usual place.
   */
  takeStaged(bag: AdditionalContext, at = bag.length): void {
    this.staged = takeStagedContext(this.owner.sessionId);
    bag.splice(at, 0, ...this.staged);
  }

  /**
   * Put every taken note back for the next turn, by {@link cleanup}'s rule. On its own, for a
   * turn that is shown but never sent: it still holds the chat until it ends.
   */
  restoreNotes(): void {
    const { sessionId, turnKey } = this.owner;
    if (!this.runtimeAttempted) {
      for (const entry of this.staged.splice(0))
        holdStagedContext(sessionId, entry.data.text, randomUUID());
    }
    if (this.owedWarning !== null) restoreContextWarning(turnKey(), this.owedWarning);
    if (this.owedCutoff !== null) restoreTurnCutoff(turnKey(), this.owedCutoff);
    if (this.owedTimers !== null) restoreTimersStopped(turnKey(), this.owedTimers);
    if (this.owedBackground !== null) restoreBackgroundStopped(turnKey(), this.owedBackground);
    this.settleNewSince();
    this.settleNewSince = () => {};
  }

  /** The words surely never went out, though the runtime was called: every note goes back. */
  neverSent(): void {
    this.runtimeAttempted = false;
    this.restoreNotes();
  }

  /**
   * Put the notes back when one of the turn's events says its words never went out. While the
   * turn still holds the chat, so the next message finds them.
   *
   * @param event - One of the turn's events.
   * @returns Whether it says so.
   */
  putBackIfUnsent(event: StreamEvent): boolean {
    if (!wordsNeverSent(event)) return false;
    this.neverSent();
    return true;
  }

  /**
   * Finish an attempt that did not become a turn. A person's staged notes go back only when the
   * runtime was never invoked: an ambiguous invocation may have read them, and a repeat is worse
   * than a loss. DorkOS's own notes (the context warning, the cutoff, the stopped timers, what is
   * new since) go back whenever the attempt failed, as before durable hand-offs: telling the agent
   * twice is harmless.
   */
  cleanup(): void {
    if (this.cleaned) return;
    this.cleaned = true;
    const { turnKey, release, endSpan } = this.owner;
    try {
      this.restoreNotes();
    } finally {
      uiTurnFacts.endTurn(turnKey());
      release();
      endSpan();
    }
  }
}

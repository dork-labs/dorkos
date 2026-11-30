/** Own context taken by a dispatch until the actual runtime invocation. */
import { randomUUID } from 'node:crypto';
import type { AdditionalContext } from '@dorkos/shared/additional-context';
import { holdStagedContext, takeStagedContext } from '../staged-context-store.js';
import { restoreContextWarning } from '../agent-compaction/context-warning.js';
import { restoreTurnCutoff, type takeTurnCutoff } from '../turn-cutoff/turn-cutoff.js';
import { restoreTimersStopped, type takeTimersStopped } from '../turn-cutoff/timers-stopped.js';
import {
  restoreBackgroundStopped,
  type takeBackgroundStoppedForTurn,
} from '../turn-cutoff/background-stopped.js';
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
   * Finish an attempt that did not become a turn. A person's staged notes go back only when the
   * runtime was never invoked: an ambiguous invocation may have read them, and a repeat is worse
   * than a loss. DorkOS's own notes (the context warning, the cutoff, the stopped timers, what is
   * new since) go back whenever the attempt failed, as before durable hand-offs: telling the agent
   * twice is harmless.
   */
  cleanup(): void {
    if (this.cleaned) return;
    this.cleaned = true;
    const { sessionId, turnKey, release, endSpan } = this.owner;
    try {
      if (!this.runtimeAttempted) {
        for (const entry of this.staged)
          holdStagedContext(sessionId, entry.data.text, randomUUID());
      }
      if (this.owedWarning !== null) restoreContextWarning(turnKey(), this.owedWarning);
      if (this.owedCutoff !== null) restoreTurnCutoff(turnKey(), this.owedCutoff);
      if (this.owedTimers !== null) restoreTimersStopped(turnKey(), this.owedTimers);
      if (this.owedBackground !== null) restoreBackgroundStopped(turnKey(), this.owedBackground);
      this.settleNewSince();
    } finally {
      uiTurnFacts.endTurn(turnKey());
      release();
      endSpan();
    }
  }
}

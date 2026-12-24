/**
 * The home's view of each copy it sent (spec `space-computer-contract` §5.6,
 * step W10): in memory only, on the home's steady clock, lasting the copy's
 * life plus the silence timeout from when it was sent (`rules.put`) or from
 * when the status that asked for its renewal arrived. So the home's view of a
 * copy always ends after the computer's, whenever the copy arrives within the
 * silence timeout. Nothing here compares a wall-clock time.
 *
 * @module services/core/hub-relay/rules-copy/copy-views
 */
import type { RulesCopy } from '@dorkos/shared/wire/rules';
import { HUB_RELAY_SILENCE_TIMEOUT_MS } from '../computer-connection.js';
import type { RulesCopyRun } from './rules-signer.js';

/** One copy as the home sees it. */
export interface CopyView {
  /** What the copy is for, so a renewal can sign it again. */
  readonly run: RulesCopyRun;
  /** The version last sent for it. */
  readonly version: number;
  /** When the home's view ends, on its steady clock. */
  readonly endsAt: number;
}

/** Every copy this home has out, by run. */
export class CopyViews {
  private readonly views = new Map<string, CopyView>();

  /**
   * Build an empty view.
   *
   * @param steady - The home's steady clock, in milliseconds.
   */
  constructor(private readonly steady: () => number) {}

  /**
   * Note a copy sent now, or renewed from a status that arrived now.
   *
   * @param copy - The copy as signed.
   */
  note(copy: RulesCopy): CopyView {
    const { version, lifeMs, rules: _rules, ...run } = copy;
    const view = { run, version, endsAt: this.steady() + lifeMs + HUB_RELAY_SILENCE_TIMEOUT_MS };
    this.views.set(copy.runId, view);
    return view;
  }

  /**
   * The run's copy while the home's view of it lasts, or `null`.
   *
   * @param runId - The run.
   */
  live(runId: string): CopyView | null {
    const view = this.views.get(runId);
    if (!view) return null;
    if (view.endsAt > this.steady()) return view;
    this.views.delete(runId);
    return null;
  }

  /**
   * The live copies on one computer, soonest to end first.
   *
   * @param computerId - The computer's channel id.
   */
  onComputer(computerId: string): CopyView[] {
    const live: CopyView[] = [];
    for (const runId of [...this.views.keys()]) {
      const view = this.live(runId);
      if (view && view.run.computerId === computerId) live.push(view);
    }
    return live.sort((a, b) => a.endsAt - b.endsAt);
  }

  /**
   * Forget a run's copy: it was dropped.
   *
   * @param runId - The run.
   */
  drop(runId: string): void {
    this.views.delete(runId);
  }
}

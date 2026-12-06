import { logger } from '../../../lib/logger.js';
import type { ComputerTurnPort } from '../../session/turn-port/index.js';
import { EXTENSION_START_PAGE, type ExtensionStartIntents } from '../extension-start/intents.js';

type Decision = 'retiring' | 'stopping';
// Reserve capacity for each index, even while a computer has yet to answer the other.
const IN_FLIGHT_PER_INDEX = 2;

/**
 * Revisit this space's durable decisions independently of the lifetime of a
 * start effect. A slow Stop cannot occupy the worker or block another run.
 */
export class ExtensionStartRecovery {
  private readonly active = { retiring: new Set<string>(), stopping: new Set<string>() };
  private readonly after = { retiring: '', stopping: '' };

  constructor(
    private readonly source: () => ExtensionStartIntents,
    private readonly computer: () => ComputerTurnPort | undefined
  ) {}

  /** Take one page from each index, wrapping so a missing computer never starves later work. */
  resume(): void {
    try {
      if (!this.computer()?.extensionStart?.current()) return;
      const source = this.source();
      this.take(source, 'retiring');
      this.take(source, 'stopping');
    } catch {
      logger.warn('[runs] could not read pending extension chat decisions');
    }
  }

  private take(source: ExtensionStartIntents, kind: Decision): void {
    const active = this.active[kind];
    if (active.size >= IN_FLIGHT_PER_INDEX) return;
    const page = source[kind](this.after[kind]);
    for (const { runId } of page) {
      if (active.size >= IN_FLIGHT_PER_INDEX) return;
      this.after[kind] = runId;
      // The Stop index can acquire this run as soon as retirement committed.
      if (active.has(runId)) continue;
      active.add(runId);
      void this.resumeOne(source, runId, kind);
    }
    if (page.length < EXTENSION_START_PAGE) this.after[kind] = '';
  }

  private async resumeOne(
    source: ExtensionStartIntents,
    runId: string,
    kind: Decision
  ): Promise<void> {
    try {
      const current = this.computer()?.extensionStart;
      if (kind === 'retiring') await source.reconcileRetirement(runId, current);
      else await source.deliverStop(runId, current);
    } catch {
      logger.warn('[runs] could not resume an extension chat decision');
    } finally {
      this.active[kind].delete(runId);
    }
  }
}

/**
 * Reads and changes agents' work queue settings after the calling surface authorizes the exact
 * action. A queue holds no items of its own: its settings and the install stop govern the agent's
 * to-do turns (ADR `261214-165920`, DOR-5704).
 *
 * @module services/work-queue/work-queue-service
 */
import { recordAudit } from '../record/audit/audit-trail.js';
import type {
  UpdateWorkQueueRequest,
  WorkQueue,
  WorkQueueHold,
} from '@dorkos/shared/work-queue-schemas';
import type { WorkQueueStore } from './work-queue-store.js';

/** What the service needs. */
export interface WorkQueueServiceDeps {
  /** The tables. */
  store: WorkQueueStore;
  /** What is stopping one agent's next start, or null. */
  holdOf(agentId: string): WorkQueueHold | null;
  /** Ask the to-do runner for a pass, because something that governs it changed. */
  wake(): void;
  /** The time now. */
  now?: () => Date;
}

/** Reads and changes agents' work queue settings. */
export class WorkQueueService {
  private readonly now: () => Date;

  /**
   * Build the service.
   *
   * @param deps - What it needs.
   */
  constructor(private readonly deps: WorkQueueServiceDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  /**
   * One agent's queue settings and what holds its next to-do turn.
   *
   * @param agentId - The agent.
   */
  read(agentId: string): WorkQueue {
    const { enabled, target } = this.deps.store.settings(agentId);
    return {
      agentId,
      enabled,
      target,
      allStopped: this.deps.store.allStopped(),
      hold: this.deps.holdOf(agentId),
    };
  }

  /**
   * Change queue settings after the surface authorizes the exact change. They govern the agent's
   * to-do turns, so a change asks the to-do runner for a pass.
   *
   * @param agentId - The agent.
   * @param body - What changes.
   */
  update(agentId: string, body: UpdateWorkQueueRequest): WorkQueue {
    // The audit row keeps the settings alone, not where each to-do stood at the time.
    const before = this.deps.store.settings(agentId);
    this.deps.store.updateSettings(
      agentId,
      {
        ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        ...(body.target !== undefined ? { target: body.target } : {}),
      },
      this.now().toISOString()
    );
    this.record('configure', agentId, before, this.deps.store.settings(agentId));
    this.deps.wake();
    return this.read(agentId);
  }

  /**
   * Stop every queue on this install, or lift the stop. A person's call. Chats
   * already running keep going; no to-do turn starts while it holds.
   *
   * @param stopped - Whether they are stopped.
   */
  setAllStopped(stopped: boolean): void {
    this.deps.store.setAllStopped(stopped, this.now().toISOString());
    this.deps.wake();
  }

  private record(verb: string, agentId: string, before: unknown, after: unknown): void {
    recordAudit({
      action: `work-queue.${verb}`,
      operation: 'modify',
      target: { type: 'agent', id: agentId },
      outcome: 'ok',
      change: [{ field: 'workQueue', before, after }],
      summary: `Changed work queue settings: ${verb}`,
    });
  }
}

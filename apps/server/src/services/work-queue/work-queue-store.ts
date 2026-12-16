/**
 * The work queue tables (DOR-3462). Synchronous (better-sqlite3), like the other small stores.
 *
 * An agent's queue settings and the install stop here govern its to-do turns (ADR
 * `261214-165920`). A queue holds no items: the agent's work is its to-dos (DOR-5704).
 *
 * @module services/work-queue/work-queue-store
 */
import { agentWorkQueues, eq, workQueueControl, type AgentWorkQueueRow, type Db } from '@dorkos/db';

/**
 * The defaults of an agent with no queue row: on, one at a time. Its to-dos start as they did
 * before the queue governed them, one after another (ADR `261214-165920`).
 */
const DEFAULT_SETTINGS = { enabled: true, target: 1 } as const;

/** The one row of the control table. */
const CONTROL_ID = 1;

/** How one queue runs. */
export type QueueSettings = Pick<AgentWorkQueueRow, 'enabled' | 'target'>;

/** What a person may change about a queue. */
export type QueueSettingsPatch = Partial<QueueSettings>;

/** Reads and writes the work queue tables. */
export class WorkQueueStore {
  /**
   * Build a store over the database.
   *
   * @param db - The DorkOS database.
   */
  constructor(private readonly db: Db) {}

  /**
   * How one agent's queue runs, or the defaults.
   *
   * @param agentId - The agent.
   */
  settings(agentId: string): QueueSettings {
    const row = this.db
      .select({ enabled: agentWorkQueues.enabled, target: agentWorkQueues.target })
      .from(agentWorkQueues)
      .where(eq(agentWorkQueues.agentId, agentId))
      .get();
    return row ?? DEFAULT_SETTINGS;
  }

  /** Whether a person stopped every queue on this install. */
  allStopped(): boolean {
    const row = this.db
      .select()
      .from(workQueueControl)
      .where(eq(workQueueControl.id, CONTROL_ID))
      .get();
    return row?.stopped ?? false;
  }

  /**
   * Stop every queue on this install, or lift the stop.
   *
   * @param stopped - Whether they are stopped.
   * @param now - The time to stamp it with.
   */
  setAllStopped(stopped: boolean, now: string): void {
    this.db
      .insert(workQueueControl)
      .values({ id: CONTROL_ID, stopped, updatedAt: now })
      .onConflictDoUpdate({ target: workQueueControl.id, set: { stopped, updatedAt: now } })
      .run();
  }

  /**
   * Change how one agent's queue runs.
   *
   * @param agentId - The agent.
   * @param patch - What changes.
   * @param now - The time to stamp it with.
   */
  updateSettings(agentId: string, patch: QueueSettingsPatch, now: string): void {
    this.db
      .insert(agentWorkQueues)
      .values({ agentId, ...this.settings(agentId), ...patch, updatedAt: now })
      .onConflictDoUpdate({
        target: agentWorkQueues.agentId,
        set: { ...patch, updatedAt: now },
      })
      .run();
  }
}

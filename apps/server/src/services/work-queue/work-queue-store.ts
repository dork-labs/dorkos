/**
 * The work queue tables (DOR-3462). Synchronous (better-sqlite3), like the other small stores.
 *
 * An agent's queue settings and the install stop here now govern its to-do turns (ADR
 * `261214-165920`). The items this table holds no longer start; they wait until they are moved
 * into to-dos (DOR-5704).
 *
 * @module services/work-queue/work-queue-store
 */
import {
  agentWorkItems,
  agentWorkQueues,
  and,
  asc,
  desc,
  eq,
  inArray,
  sql,
  workQueueControl,
  workQueueItemAuthority,
  type AgentWorkItemRow,
  type AgentWorkQueueRow,
  type Db,
} from '@dorkos/db';

/**
 * The defaults of an agent with no queue row: on, one at a time. Its to-dos start as they did
 * before the queue governed them, one after another (ADR `261214-165920`).
 */
const DEFAULT_SETTINGS = { enabled: true, target: 1 } as const;

/** The one row of the control table. */
const CONTROL_ID = 1;

/** How many ended items a read returns per agent. */
const RECENT_LIMIT = 20;

/** The states of an item a chat holds, or was about to. */
const ACTIVE = ['starting', 'running'] as const;

/** How one queue runs. */
export type QueueSettings = Pick<AgentWorkQueueRow, 'enabled' | 'target'>;

/** What a person may change about a queue. */
export type QueueSettingsPatch = Partial<QueueSettings>;

/** The fields an item is created with. */
export type NewWorkItem = Pick<
  AgentWorkItemRow,
  'id' | 'agentId' | 'title' | 'prompt' | 'cwd' | 'addedBy' | 'createdAt'
>;

/** Reads and writes the work queue tables. */
export class WorkQueueStore {
  /**
   * Build a store over the database.
   *
   * @param db - The DorkOS database.
   */
  constructor(private readonly db: Db) {}

  /** Read an item's durable author and bounds, kept for its move into a to-do (DOR-5704). */
  authority(itemId: string) {
    return this.db
      .select()
      .from(workQueueItemAuthority)
      .where(eq(workQueueItemAuthority.itemId, itemId))
      .get();
  }

  /** Save the author once; neither requeue nor a later requester replaces it. */
  recordAuthority(row: typeof workQueueItemAuthority.$inferInsert): void {
    this.db.insert(workQueueItemAuthority).values(row).onConflictDoNothing().run();
  }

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

  /**
   * Put an item at the back of its queue.
   *
   * @param item - The item.
   */
  add(item: NewWorkItem): AgentWorkItemRow {
    const row: AgentWorkItemRow = {
      ...item,
      position: this.nextPosition(item.agentId),
      state: 'queued',
      outcome: null,
      note: null,
      sessionId: null,
      accountId: null,
      startedAt: null,
      endedAt: null,
    };
    this.db.insert(agentWorkItems).values(row).run();
    return row;
  }

  /**
   * One item by id.
   *
   * @param id - The item.
   */
  get(id: string): AgentWorkItemRow | undefined {
    return this.db.select().from(agentWorkItems).where(eq(agentWorkItems.id, id)).get();
  }

  /**
   * One agent's waiting items in order, then its active ones.
   *
   * @param agentId - The agent.
   */
  open(agentId: string): AgentWorkItemRow[] {
    return this.db
      .select()
      .from(agentWorkItems)
      .where(
        and(
          eq(agentWorkItems.agentId, agentId),
          inArray(agentWorkItems.state, ['queued', ...ACTIVE])
        )
      )
      .orderBy(asc(agentWorkItems.position))
      .all();
  }

  /**
   * One agent's most recently ended items.
   *
   * @param agentId - The agent.
   */
  recent(agentId: string): AgentWorkItemRow[] {
    return this.db
      .select()
      .from(agentWorkItems)
      .where(and(eq(agentWorkItems.agentId, agentId), eq(agentWorkItems.state, 'ended')))
      .orderBy(desc(agentWorkItems.endedAt))
      .limit(RECENT_LIMIT)
      .all();
  }

  /**
   * How many items wait in one agent's queue.
   *
   * @param agentId - The agent.
   */
  countQueued(agentId: string): number {
    const row = this.db
      .select({ count: sql<number>`count(*)` })
      .from(agentWorkItems)
      .where(and(eq(agentWorkItems.agentId, agentId), eq(agentWorkItems.state, 'queued')))
      .get();
    return row?.count ?? 0;
  }

  /**
   * Put an ended item at the back of its queue again. Only a person's explicit ask reaches this.
   *
   * @param id - The item.
   * @returns Whether it moved.
   */
  requeue(id: string): boolean {
    const item = this.get(id);
    if (!item) return false;
    const result = this.db
      .update(agentWorkItems)
      .set({
        state: 'queued',
        position: this.nextPosition(item.agentId),
        outcome: null,
        note: null,
        sessionId: null,
        accountId: null,
        startedAt: null,
        endedAt: null,
      })
      .where(and(eq(agentWorkItems.id, id), eq(agentWorkItems.state, 'ended')))
      .run();
    return result.changes === 1;
  }

  /**
   * Remove an item that is still waiting.
   *
   * @param id - The item.
   * @returns Whether it was removed.
   */
  remove(id: string): boolean {
    const result = this.db
      .delete(agentWorkItems)
      .where(and(eq(agentWorkItems.id, id), eq(agentWorkItems.state, 'queued')))
      .run();
    return result.changes === 1;
  }

  /**
   * Set the order of the waiting items.
   *
   * @param agentId - The agent.
   * @param itemIds - The items, first first.
   */
  reorder(agentId: string, itemIds: readonly string[]): void {
    this.db.transaction((tx) => {
      itemIds.forEach((id, position) => {
        tx.update(agentWorkItems)
          .set({ position })
          .where(
            and(
              eq(agentWorkItems.id, id),
              eq(agentWorkItems.agentId, agentId),
              eq(agentWorkItems.state, 'queued')
            )
          )
          .run();
      });
    });
  }

  private nextPosition(agentId: string): number {
    const row = this.db
      .select({ top: sql<number | null>`max(position)` })
      .from(agentWorkItems)
      .where(eq(agentWorkItems.agentId, agentId))
      .get();
    return (row?.top ?? -1) + 1;
  }
}

/**
 * Core service for the Activity Feed — write, query, and prune activity events.
 *
 * All public methods are safe to call from any route or service. `emit()` is
 * fire-and-forget: it catches all errors internally so callers never need
 * try/catch wrappers.
 *
 * @module services/record/activity/activity-service
 */
import { ulid } from 'ulidx';
import { lt, gt, inArray, ne, or } from 'drizzle-orm';
import { desc, and, eq, activityEvents, type Db } from '@dorkos/db';
import type {
  ActivityItem,
  ListActivityQuery,
  ListActivityResponse,
  ActorType,
  ActivityCategory,
} from '@dorkos/shared/activity-schemas';
import type { SQL } from 'drizzle-orm';
import { logger } from '../../../lib/logger.js';

/** Input shape for `emit()`. Only `actorType`, `actorLabel`, `category`, `eventType`, and `summary` are required. */
interface EmitEvent {
  /** The event's id, when the caller must know it now (an Undo offered at once); a new one otherwise. */
  id?: string;
  occurredAt?: string;
  actorType: ActorType;
  actorId?: string | null;
  actorLabel: string;
  category: ActivityCategory;
  eventType: string;
  resourceType?: string | null;
  resourceId?: string | null;
  resourceLabel?: string | null;
  summary: string;
  linkPath?: string | null;
  metadata?: Record<string, unknown> | null;
  /**
   * The audit row's member mark (spec `member-checks` §7.2): `'outside'` for an allowed
   * call by a caller the member directory made no member of. Not stored in the feed and
   * never part of `metadata`: it is handed to observers beside the event, so the audit
   * tee can carry it, and only server code that read the member gate's answer sets it.
   */
  auditMember?: 'outside';
}

/** What an observer is handed beside the event: facts the feed does not store. */
export interface ActivityObserverFacts {
  /** The audit row's member mark; see `EmitEvent.auditMember`. */
  readonly auditMember?: 'outside';
}

/**
 * Something that wants to know an event landed, as it landed.
 *
 * Called with the event exactly as it was written, AFTER the write succeeded —
 * so an observer never reacts to something that failed to persist.
 */
export type ActivityObserver = (event: ActivityItem, facts: ActivityObserverFacts) => void;

/** One stored row, as the public shape: metadata parsed back into an object. */
function toActivityItem(row: typeof activityEvents.$inferSelect): ActivityItem {
  return {
    id: row.id,
    occurredAt: row.occurredAt,
    actorType: row.actorType as ActorType,
    actorId: row.actorId,
    actorLabel: row.actorLabel,
    category: row.category as ActivityCategory,
    eventType: row.eventType,
    resourceType: row.resourceType,
    resourceId: row.resourceId,
    resourceLabel: row.resourceLabel,
    summary: row.summary,
    linkPath: row.linkPath,
    metadata: row.metadata ? (JSON.parse(row.metadata) as Record<string, unknown>) : null,
  };
}

/**
 * Manages the activity_events table — append-only event log with
 * cursor-based pagination and time-based pruning.
 */
export class ActivityService {
  /**
   * Who is watching the log. A set rather than a single slot: a second observer
   * must never silently replace the first, which is the trap a `setOnX` seam
   * sets for the next caller.
   */
  private readonly observers = new Set<ActivityObserver>();

  constructor(private db: Db) {}

  /**
   * Watch events as they land — the seam the moment detectors ride
   * (team-room-home spec D5.1).
   *
   * **This is what lets a detector run without a timer.** Schedules, runs and
   * connections all already write here, so "something happened" is a question
   * this log answers as it happens; a poller would be a second, worse copy of
   * the same knowledge.
   *
   * An observer is called synchronously and must be cheap. It may throw —
   * {@link ActivityService.emit} swallows it — but nothing it does can undo the
   * write it is reacting to.
   *
   * @param observer - What to call with each event.
   * @returns An unsubscribe function.
   */
  observe(observer: ActivityObserver): () => void {
    this.observers.add(observer);
    return () => this.observers.delete(observer);
  }

  /**
   * Fire-and-forget event emission. Never throws.
   * Call this after the primary operation succeeds.
   *
   * @param event - Activity event fields to persist
   */
  async emit(event: EmitEvent): Promise<void> {
    try {
      await this.write(event);
    } catch (err) {
      logger.warn('[Activity] Failed to emit activity event', { err, event: event.eventType });
    }
  }

  /**
   * Emit an event and say whether it was saved. Never throws.
   *
   * For a caller whose next step depends on the line existing, such as a held
   * connected-app action that may run only once its record is durable
   * (`connectors/execution/destructive-hold.ts`). {@link ActivityService.emit}
   * swallows a failed write, which is right for a feed line and wrong there.
   *
   * @param event - Activity event fields to persist
   * @returns Whether the row was written.
   */
  async tryEmit(event: EmitEvent): Promise<boolean> {
    try {
      await this.write(event);
      return true;
    } catch (err) {
      logger.warn('[Activity] Failed to save an activity event', { err, event: event.eventType });
      return false;
    }
  }

  /** Insert one row, then tell the observers. Throws when the insert fails. */
  private async write(event: EmitEvent): Promise<void> {
    const now = new Date().toISOString();
    const row = {
      id: event.id ?? ulid(),
      occurredAt: event.occurredAt ?? now,
      actorType: event.actorType,
      actorId: event.actorId ?? null,
      actorLabel: event.actorLabel,
      category: event.category,
      eventType: event.eventType,
      resourceType: event.resourceType ?? null,
      resourceId: event.resourceId ?? null,
      resourceLabel: event.resourceLabel ?? null,
      summary: event.summary,
      linkPath: event.linkPath ?? null,
      metadata: event.metadata ? JSON.stringify(event.metadata) : null,
      createdAt: now,
    };
    await this.db.insert(activityEvents).values(row);
    this.notify(
      { ...row, metadata: event.metadata ?? null },
      event.auditMember ? { auditMember: event.auditMember } : {}
    );
  }

  /**
   * Hand an event to every observer, one failure at a time.
   *
   * Each observer is guarded on its own: a reaction that throws must cost
   * neither the write that already happened nor the other observers.
   *
   * @param item - The event as it was written.
   * @param facts - What the feed does not store, for the observers.
   */
  private notify(item: ActivityItem, facts: ActivityObserverFacts): void {
    for (const observer of this.observers) {
      try {
        observer(item, facts);
      } catch (err) {
        logger.warn('[Activity] An activity observer failed', { err, event: item.eventType });
      }
    }
  }

  /**
   * Query activity events with cursor-based pagination and filtering, newest
   * first, the higher id first on a tie.
   *
   * @param query - Pagination and filter parameters
   * @param after - For a reader paging on the whole key (the permission
   *   history): only rows after this one in that order, ties on the time included.
   */
  async list(
    query: ListActivityQuery,
    after?: { at: string; id: string }
  ): Promise<ListActivityResponse> {
    const { limit, before, categories, actorType, actorId, resourceId, since } = query;
    const conditions: SQL[] = [];

    if (before) {
      conditions.push(lt(activityEvents.occurredAt, before));
    }
    if (after) {
      const sameTime = and(
        eq(activityEvents.occurredAt, after.at),
        lt(activityEvents.id, after.id)
      );
      conditions.push(or(lt(activityEvents.occurredAt, after.at), sameTime)!);
    }
    if (categories) {
      const cats = categories.split(',').map((c) => c.trim()) as ActivityCategory[];
      conditions.push(inArray(activityEvents.category, cats));
    }
    if (actorType) {
      conditions.push(eq(activityEvents.actorType, actorType));
    }
    if (actorId) {
      conditions.push(eq(activityEvents.actorId, actorId));
    }
    if (resourceId) {
      conditions.push(eq(activityEvents.resourceId, resourceId));
    }
    if (since) {
      conditions.push(gt(activityEvents.occurredAt, since));
    }

    // Fetch limit + 1 to detect whether more pages exist
    const rows = await this.db
      .select()
      .from(activityEvents)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(activityEvents.occurredAt), desc(activityEvents.id))
      .limit(limit + 1);

    const hasMore = rows.length > limit;
    const items = rows.slice(0, limit);

    return {
      items: items.map(toActivityItem),
      nextCursor: hasMore && items.length > 0 ? items[items.length - 1].occurredAt : null,
    };
  }

  /**
   * Every event of these types since a moment, oldest first.
   *
   * For a boot step that must find what an earlier process started and never
   * finished, such as a held connected-app action a restart dropped
   * (`connectors/execution/destructive-hold.ts`). Not paged: callers ask for
   * rare event types over a bounded window.
   *
   * @param eventTypes - The event types to read.
   * @param since - ISO 8601 lower bound, exclusive.
   * @returns The events, oldest first.
   */
  async listByEventTypes(eventTypes: readonly string[], since: string): Promise<ActivityItem[]> {
    if (eventTypes.length === 0) return [];
    const rows = await this.db
      .select()
      .from(activityEvents)
      .where(
        and(
          inArray(activityEvents.eventType, [...eventTypes]),
          gt(activityEvents.occurredAt, since)
        )
      )
      .orderBy(activityEvents.occurredAt);
    return rows.map(toActivityItem);
  }

  /**
   * Read one event by its id, e.g. the permission change an Undo names.
   *
   * @param id - The event's ULID.
   * @returns The event, or `undefined` when there is none (or it was pruned).
   */
  async get(id: string): Promise<ActivityItem | undefined> {
    const [row] = await this.db
      .select()
      .from(activityEvents)
      .where(eq(activityEvents.id, id))
      .limit(1);
    return row ? toActivityItem(row) : undefined;
  }

  /**
   * Prune events older than the retention period.
   * Called at server startup and optionally by a Tasks schedule.
   *
   * The `permissions` category is exempt (spec `agent-permissions` D14): it is
   * low volume, and a permission history that forgets cannot answer "who
   * allowed this".
   *
   * @param retentionDays - Days to retain events (default 365, the `activity.retentionDays` default)
   * @returns Number of deleted rows
   */
  async prune(retentionDays: number = 365): Promise<number> {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - retentionDays);

    const result = await this.db
      .delete(activityEvents)
      .where(
        and(
          lt(activityEvents.occurredAt, cutoff.toISOString()),
          ne(activityEvents.category, 'permissions')
        )
      );

    return result.changes;
  }
}

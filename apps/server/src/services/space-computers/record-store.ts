/**
 * The computer records and placements, as stored (spec `space-computer-contract`
 * §8 and §9, step W5): the only module that writes `space_computers`. It reads
 * `space_computer_agents` and writes none of it: `placement-sync.ts` (W11) is
 * its one writer, whose placement writer has no caller before step W18's move.
 *
 * Every write is a whole transaction. A record is never deleted once a link
 * stood, only marked unlinked; the one exception is a record made for a link
 * whose row then failed to write, which never named a linked computer
 * ({@link SpaceComputerStore.withdraw}). Two things a failed write leaves as
 * they are: an older record of the same channel that the new one closed stays
 * closed (the next boot's repair gives the channel a record again), and a
 * process that stops between the record and its row leaves a record that only
 * ever says `linked` and then, from the next boot's repair, `unlinked`, shown
 * among the unlinked computers.
 *
 * @module services/space-computers/record-store
 */
import { monotonicFactory } from 'ulidx';
import { and, eq, inArray, isNull, spaceComputerAgents, spaceComputers, type Db } from '@dorkos/db';
import {
  SPACE_COMPUTER_MAX_EVENTS,
  SPACE_COMPUTER_MAX_REFUSAL_COUNT,
  SpaceComputerEventSchema,
  SpaceComputerAppVersionSchema,
  SpaceComputerFeaturesSchema,
  type SpaceComputerEvent,
  type SpaceComputerKind,
} from '@dorkos/shared/space-computers';
import type { RunnerLeaseEnded, RunnerLeaseEndReason } from '@dorkos/shared/wire/status';
import { z } from 'zod';

/** One record as stored, its JSON read. */
export interface SpaceComputerRecord {
  readonly id: string;
  readonly channelComputerId: string | null;
  readonly name: string;
  readonly kind: SpaceComputerKind;
  readonly cloudComputerId: string | null;
  readonly installHostHash: string | null;
  readonly linkedBy: string | null;
  readonly linkedAt: string;
  readonly unlinkedAt: string | null;
  readonly lastSeenAt: string | null;
  readonly features: readonly string[] | null;
  readonly appVersion: string | null;
  readonly events: readonly SpaceComputerEvent[];
}

/** An agent placed on a computer. */
export interface StoredPlacement {
  readonly agentId: string;
  readonly hostId: string;
  readonly placedAt: string;
}

/** What a new record of a linked computer holds. */
export interface NewLinkedRecord {
  readonly channelComputerId: string;
  readonly name: string;
  readonly kind: Exclude<SpaceComputerKind, 'own'>;
  readonly cloudComputerId: string | null;
  readonly linkedBy: string | null;
  /** How it came to be: a link from a code, or the boot's repair. */
  readonly made: 'linked' | 'repaired';
}

/** What a relink changed, so a row that then fails to write can take it back. */
export interface RelinkUndo {
  /** `linkedBy` before the relink. */
  readonly linkedBy: string | null;
  /** The event the relink added. */
  readonly event: SpaceComputerEvent;
}

/** Ids that sort in the order they were made, even within one millisecond. */
const ulid = monotonicFactory();

const EventsSchema = z.array(SpaceComputerEventSchema);

/** Stored JSON, read; anything that does not parse reads as `fallback`. */
function readJson<T>(raw: string | null, schema: z.ZodType<T>, fallback: T): T {
  if (raw === null) return fallback;
  try {
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : fallback;
  } catch {
    return fallback;
  }
}

type Row = typeof spaceComputers.$inferSelect;

function recordOf(row: Row): SpaceComputerRecord {
  return {
    id: row.id,
    channelComputerId: row.channelComputerId,
    name: row.name,
    kind: row.kind,
    cloudComputerId: row.cloudComputerId,
    installHostHash: row.installHostHash,
    linkedBy: row.linkedBy,
    linkedAt: row.linkedAt,
    unlinkedAt: row.unlinkedAt,
    lastSeenAt: row.lastSeenAt,
    features: readJson<readonly string[] | null>(
      row.featuresJson,
      SpaceComputerFeaturesSchema,
      null
    ),
    appVersion: row.appVersion,
    events: readJson(row.eventsJson, EventsSchema, []),
  };
}

/** The events with one more first, the oldest dropped past the cap. */
function withEvent(events: readonly SpaceComputerEvent[], event: SpaceComputerEvent): string {
  return JSON.stringify([event, ...events].slice(0, SPACE_COMPUTER_MAX_EVENTS));
}

/** The machine store's computer records, over one database. */
export class SpaceComputerStore {
  /**
   * Read and write the records over one database.
   *
   * @param db - The server's database.
   * @param now - The clock; injectable for tests.
   */
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date()
  ) {}

  /** Every record, linked or not. A space holds a few dozen at most. */
  all(): SpaceComputerRecord[] {
    return this.db.select().from(spaceComputers).all().map(recordOf);
  }

  /**
   * One record, or `undefined`.
   *
   * @param id - The record's ULID.
   */
  get(id: string): SpaceComputerRecord | undefined {
    const row = this.db.select().from(spaceComputers).where(eq(spaceComputers.id, id)).get();
    return row ? recordOf(row) : undefined;
  }

  /**
   * The agents placed on these computers.
   *
   * @param hostIds - The records' ULIDs.
   */
  placementsOn(hostIds: readonly string[]): StoredPlacement[] {
    if (hostIds.length === 0) return [];
    return this.db
      .select({
        agentId: spaceComputerAgents.agentId,
        hostId: spaceComputerAgents.hostId,
        placedAt: spaceComputerAgents.placedAt,
      })
      .from(spaceComputerAgents)
      .where(inArray(spaceComputerAgents.hostId, [...hostIds]))
      .all();
  }

  /**
   * Make the home's own record, once; later calls leave it as it is but fill
   * in its install hash when it had none.
   *
   * @param own - Its name, and this install's one-way hash when known.
   * @returns The home's record.
   */
  ensureOwn(own: { name: string; installHostHash: string | null }): SpaceComputerRecord {
    return this.db.transaction((tx) => {
      const found = tx.select().from(spaceComputers).where(eq(spaceComputers.kind, 'own')).get();
      if (found) {
        if (found.installHostHash === null && own.installHostHash !== null) {
          tx.update(spaceComputers)
            .set({ installHostHash: own.installHostHash })
            .where(eq(spaceComputers.id, found.id))
            .run();
          return recordOf({ ...found, installHostHash: own.installHostHash });
        }
        return recordOf(found);
      }
      const row = tx
        .insert(spaceComputers)
        .values({
          id: ulid(),
          channelComputerId: null,
          name: own.name,
          kind: 'own',
          cloudComputerId: null,
          installHostHash: own.installHostHash,
          linkedBy: null,
          linkedAt: this.now().toISOString(),
        })
        .returning()
        .get();
      return recordOf(row);
    });
  }

  /**
   * Make a linked computer's record. A record still marked linked under the
   * same channel id is marked unlinked first, in the same transaction: a
   * channel has one live record.
   *
   * @param record - What the new record holds.
   * @returns The new record.
   */
  createLinked(record: NewLinkedRecord): SpaceComputerRecord {
    const at = this.now().toISOString();
    return this.db.transaction((tx) => {
      const stale = tx
        .select()
        .from(spaceComputers)
        .where(
          and(
            eq(spaceComputers.channelComputerId, record.channelComputerId),
            isNull(spaceComputers.unlinkedAt)
          )
        )
        .all();
      for (const old of stale) {
        tx.update(spaceComputers)
          .set({
            unlinkedAt: at,
            eventsJson: withEvent(recordOf(old).events, { code: 'unlinked', at }),
          })
          .where(eq(spaceComputers.id, old.id))
          .run();
      }
      const row = tx
        .insert(spaceComputers)
        .values({
          id: ulid(),
          channelComputerId: record.channelComputerId,
          name: record.name,
          kind: record.kind,
          cloudComputerId: record.cloudComputerId,
          installHostHash: null,
          linkedBy: record.linkedBy,
          linkedAt: at,
          eventsJson: withEvent([], { code: record.made, at }),
        })
        .returning()
        .get();
      return recordOf(row);
    });
  }

  /**
   * Take back a record made for a link whose row then failed to write: it
   * never named a linked computer. Only a record with no placement and no
   * event but its own `linked`.
   *
   * @param id - The record's ULID.
   */
  withdraw(id: string): void {
    this.db.transaction((tx) => {
      const row = tx.select().from(spaceComputers).where(eq(spaceComputers.id, id)).get();
      if (!row || row.kind === 'own' || recordOf(row).events.length !== 1) return;
      const placed = tx
        .select()
        .from(spaceComputerAgents)
        .where(eq(spaceComputerAgents.hostId, id))
        .get();
      if (placed) return;
      tx.delete(spaceComputers).where(eq(spaceComputers.id, id)).run();
    });
  }

  /**
   * Record a relink of a linked computer, before its row is written: the same
   * record, a new event, and `linkedBy` from the new code, replacing the first
   * link's. The id and the first `linkedAt` stay.
   *
   * @param id - The record's ULID.
   * @param linkedBy - The new code's minter when a person, otherwise null.
   * @returns The record as it now stands and what {@link undoRelink} needs, or
   *   `undefined` when there is no such record.
   */
  relinked(
    id: string,
    linkedBy: string | null
  ): { readonly record: SpaceComputerRecord; readonly undo: RelinkUndo } | undefined {
    const at = this.now().toISOString();
    return this.db.transaction((tx) => {
      const row = tx.select().from(spaceComputers).where(eq(spaceComputers.id, id)).get();
      if (!row) return undefined;
      const eventsJson = withEvent(recordOf(row).events, { code: 'relinked', at });
      tx.update(spaceComputers)
        .set({ linkedBy, eventsJson })
        .where(eq(spaceComputers.id, id))
        .run();
      return {
        record: recordOf({ ...row, linkedBy, eventsJson }),
        undo: { linkedBy: row.linkedBy, event: { code: 'relinked', at } },
      };
    });
  }

  /**
   * Take back a relink whose row then failed to write: the old `linkedBy`
   * again, and the relink's own event gone. Only that event is taken out, so
   * a rename that landed between the two keeps its event.
   *
   * @param id - The record's ULID.
   * @param undo - What {@link relinked} handed back.
   */
  undoRelink(id: string, undo: RelinkUndo): void {
    this.db.transaction((tx) => {
      const row = tx.select().from(spaceComputers).where(eq(spaceComputers.id, id)).get();
      if (!row) return;
      const events = [...recordOf(row).events];
      const ours = events.findIndex(
        (event) => event.code === undo.event.code && event.at === undo.event.at
      );
      if (ours !== -1) events.splice(ours, 1);
      tx.update(spaceComputers)
        .set({ linkedBy: undo.linkedBy, eventsJson: JSON.stringify(events) })
        .where(eq(spaceComputers.id, id))
        .run();
    });
  }

  /**
   * Mark a linked computer's record unlinked. The home's own is never.
   *
   * @param id - The record's ULID.
   * @returns Whether a linked record was marked.
   */
  markUnlinked(id: string): boolean {
    const at = this.now().toISOString();
    return this.db.transaction((tx) => {
      const row = tx.select().from(spaceComputers).where(eq(spaceComputers.id, id)).get();
      if (!row || row.kind === 'own' || row.unlinkedAt !== null) return false;
      tx.update(spaceComputers)
        .set({
          unlinkedAt: at,
          eventsJson: withEvent(recordOf(row).events, { code: 'unlinked', at }),
        })
        .where(eq(spaceComputers.id, id))
        .run();
      return true;
    });
  }

  /**
   * Give a record a new name a person chose.
   *
   * @param id - The record's ULID.
   * @param name - The new name, already checked.
   * @returns The record as it now stands, or `undefined` when there is none.
   */
  rename(id: string, name: string): SpaceComputerRecord | undefined {
    const at = this.now().toISOString();
    return this.db.transaction((tx) => {
      const row = tx.select().from(spaceComputers).where(eq(spaceComputers.id, id)).get();
      if (!row) return undefined;
      if (row.name === name) return recordOf(row);
      const eventsJson = withEvent(recordOf(row).events, { code: 'renamed', at });
      tx.update(spaceComputers).set({ name, eventsJson }).where(eq(spaceComputers.id, id)).run();
      return recordOf({ ...row, name, eventsJson });
    });
  }

  /**
   * Record when a linked computer was last present (spec §4.5). Never moves it
   * back, and never touches an unlinked record or the home's own.
   *
   * @param id - The record's ULID.
   * @param at - When it was last heard, ISO 8601.
   */
  seen(id: string, at: string): void {
    this.db.transaction((tx) => {
      const row = tx.select().from(spaceComputers).where(eq(spaceComputers.id, id)).get();
      if (!row || row.kind === 'own' || row.unlinkedAt !== null) return;
      if (row.lastSeenAt !== null && row.lastSeenAt >= at) return;
      tx.update(spaceComputers).set({ lastSeenAt: at }).where(eq(spaceComputers.id, id)).run();
    });
  }

  /**
   * Record what a linked computer's hello named, when its connection became
   * live: its features and its DorkOS version. A list or version that does
   * not read is left out, never trimmed.
   *
   * @param id - The record's ULID.
   * @param hello - Its features and version.
   */
  heard(id: string, hello: { features: readonly string[]; appVersion: string }): void {
    const features = SpaceComputerFeaturesSchema.safeParse(hello.features);
    const version = SpaceComputerAppVersionSchema.safeParse(hello.appVersion);
    this.db.transaction((tx) => {
      const row = tx.select().from(spaceComputers).where(eq(spaceComputers.id, id)).get();
      if (!row || row.kind === 'own' || row.unlinkedAt !== null) return;
      tx.update(spaceComputers)
        .set({
          featuresJson: features.success ? JSON.stringify(features.data) : row.featuresJson,
          appVersion: version.success ? version.data : row.appVersion,
        })
        .where(eq(spaceComputers.id, id))
        .run();
    });
  }

  /**
   * Record that a second copy of a linked computer dialled while the first
   * was heard (spec §4.4): one event per run of refusals.
   *
   * @param id - The record's ULID.
   */
  duplicateRefused(id: string): void {
    this.appendEvent(id, { code: 'duplicate', at: this.now().toISOString() });
  }

  /**
   * Record that the computer's reports came ahead of the home's clock, so the
   * home kept them waiting until the clocks agree (W17): one event per run.
   *
   * @param id - The record's ULID.
   */
  clockAhead(id: string): void {
    this.appendEvent(id, { code: 'clock-ahead', at: this.now().toISOString() });
  }

  /**
   * Record that this Mac's home key is gone while the computer is linked to
   * it: it must be linked again (spec `space-computer-contract` §4.6, W6).
   *
   * @param id - The record's ULID.
   */
  homeKeyLost(id: string): void {
    this.appendEvent(id, { code: 'home-key-lost', at: this.now().toISOString() });
  }

  /**
   * Record a run of refusals the computer met at an address it took for its
   * home, as it reported once it reached its home: how many, and since when.
   * One event per record, folded with the last; a count and a time, never the
   * computer's words.
   *
   * @param id - The record's ULID.
   * @param run - How many refusals, and when the first was (ISO 8601).
   */
  homeRefused(id: string, run: { count: number; since: string }): void {
    this.countEvent(id, 'home-refused', run);
  }

  /**
   * Record that agents placed on the computer had no runner lease there with
   * no move under way (W18): a disagreement between the two, folded like
   * {@link homeRefused}.
   *
   * @param id - The record's ULID.
   * @param count - How many times.
   */
  noRunnerLease(id: string, count = 1): void {
    this.countEvent(id, 'no-runner-lease', { count, since: this.now().toISOString() });
  }

  /**
   * Record that the computer stopped chats because a runner lease ended there
   * (W18), as it reported: why, how many, and since when, folded like
   * {@link homeRefused}.
   *
   * @param id - The record's ULID.
   * @param ended - What the computer reported.
   */
  leaseEnded(id: string, ended: RunnerLeaseEnded): void {
    this.countEvent(id, `lease-${ended.why}`, { count: ended.chats, since: ended.since });
  }

  /**
   * At most one event of a counted code per record: a computer that reports
   * often must never push its record's other events out. The counts add up,
   * capped, and the earliest time stays.
   */
  private countEvent(
    id: string,
    code: 'home-refused' | 'no-runner-lease' | `lease-${RunnerLeaseEndReason}`,
    run: { count: number; since: string }
  ): void {
    this.appendEvent(id, { code, at: run.since, count: run.count }, (events) => {
      const kept = events.find((event) => event.code === code);
      if (!kept) return { events, event: null };
      return {
        events: events.filter((event) => event !== kept),
        event: {
          code,
          at: kept.at < run.since ? kept.at : run.since,
          count: Math.min((kept.count ?? 0) + run.count, SPACE_COMPUTER_MAX_REFUSAL_COUNT),
        },
      };
    });
  }

  private appendEvent(
    id: string,
    event: SpaceComputerEvent,
    fold?: (events: readonly SpaceComputerEvent[]) => {
      events: readonly SpaceComputerEvent[];
      event: SpaceComputerEvent | null;
    }
  ): void {
    this.db.transaction((tx) => {
      const row = tx.select().from(spaceComputers).where(eq(spaceComputers.id, id)).get();
      if (!row) return;
      const folded = fold?.(recordOf(row).events);
      tx.update(spaceComputers)
        .set({
          eventsJson: withEvent(folded?.events ?? recordOf(row).events, folded?.event ?? event),
        })
        .where(eq(spaceComputers.id, id))
        .run();
    });
  }
}

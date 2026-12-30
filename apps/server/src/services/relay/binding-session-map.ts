/**
 * The router's persisted session map: how one entry is read off disk, and how
 * one is described back out.
 *
 * Split from `binding-router.ts` because neither half is about routing. Both
 * are about the shape of a file the router happens to own, and both carry a
 * correctness note that is easy to lose next to four hundred lines of dispatch
 * logic — a legacy on-disk shape that must keep parsing, and a key whose middle
 * segment must not be guessed at.
 *
 * @module services/relay/binding-session-map
 */
import type { AdapterBinding, RelayEnvelope } from '@dorkos/shared/relay-schemas';
import type { BindingSessionEntry } from './binding-router.js';
import { extractPlatformUserId } from './platform-identity.js';
import { readFile } from 'node:fs/promises';
import { eq, relayBindingSessionMap, type Db, type DbTransaction } from '@dorkos/db';
import { writeFileAtomic } from '@dorkos/shared/atomic-write';
import { logger } from '../../lib/logger.js';
import type { RelayBindingBirth } from '../core/runtime-seam/bind-session-write.js';

/** What the router remembers about one session. */
export interface SessionRecord {
  sessionId: string;
  /** Epoch ms of the last message routed through it; 0 when never observed. */
  lastActivityAt: number;
  /** Changes when the route is moved to another agent. */
  generation?: string;
}

/**
 * The session-map key one message belongs to, or `undefined` for the
 * stateless strategy, which keeps no session to key.
 *
 * @param binding - The resolved binding.
 * @param chatId - The chat the message came from.
 * @param envelope - The inbound envelope (carries the platform user id).
 */
export function sessionKeyFor(
  binding: AdapterBinding,
  chatId: string | undefined,
  envelope: RelayEnvelope
): string | undefined {
  if (binding.sessionStrategy === 'stateless') return undefined;

  if (binding.sessionStrategy === 'per-user') {
    const userId = extractPlatformUserId(envelope.payload);
    if (!userId) {
      // No platform identity on this message — fall back to the chat, which
      // is what per-chat would have done. Said out loud because a per-user
      // binding silently behaving as per-chat is the bug this replaced.
      logger.warn(
        `[BindingRouter] Binding ${binding.id} uses the per-user strategy but this ` +
          `message carries no platform user id; falling back to a per-chat session. ` +
          `Everyone in this conversation will share one session.`
      );
      return `${binding.id}:chat:${chatId ?? 'unknown'}`;
    }
    return `${binding.id}:user:${userId}`;
  }

  return `${binding.id}:chat:${chatId ?? 'default'}`;
}

/**
 * Read one persisted session entry, in either shape it can be on disk.
 *
 * The file used to hold `[key, sessionId]` pairs and now holds
 * `[key, {sessionId, lastActivityAt}]`. A file written by an older build is
 * read, not discarded: its sessions are real, they simply have no recorded
 * activity yet, which is exactly what `lastActivityAt: 0` says.
 *
 * @param entry - One parsed JSON array element.
 * @returns The key/record pair, or `null` when the entry is malformed.
 */
function parseSessionEntry(entry: unknown): [string, SessionRecord] | null {
  if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string') return null;
  const [key, value] = entry as [string, unknown];

  if (typeof value === 'string') return [key, { sessionId: value, lastActivityAt: 0 }];

  if (value !== null && typeof value === 'object') {
    const { sessionId, lastActivityAt } = value as Record<string, unknown>;
    if (typeof sessionId !== 'string') return null;
    return [
      key,
      {
        sessionId,
        lastActivityAt: typeof lastActivityAt === 'number' ? lastActivityAt : 0,
      },
    ];
  }

  return null;
}

const LOCAL_MAP = 'local';

interface PreparedRelayBirth extends RelayBindingBirth {
  assertCurrent(): void;
}

/** Construct the birth witness once the creator has minted and resolved the session. */
export type PrepareRelayBirth = (
  id: string,
  runtime: string,
  agentPath: string
) => PreparedRelayBirth;

function parseMap(value: unknown, restoreGeneration: boolean): Map<string, SessionRecord> {
  if (!Array.isArray(value)) {
    logger.warn('BindingRouter: sessionMap is not an array, starting fresh');
    return new Map();
  }
  const entries = value.flatMap((entry: unknown) => {
    const parsed = parseSessionEntry(entry);
    if (!parsed) return [];
    if (restoreGeneration && Array.isArray(entry)) {
      const row: unknown = entry[1];
      if (
        row &&
        typeof row === 'object' &&
        'generation' in row &&
        typeof row.generation === 'string'
      )
        parsed[1].generation = row.generation;
    }
    return [parsed];
  });
  if (entries.length < value.length)
    logger.warn(
      `BindingRouter: discarded ${value.length - entries.length} malformed sessionMap entries`
    );
  return new Map(entries);
}

/** Persistence for the existing ordered map, with one import from its legacy file. */
class BindingSessionMapPersistence {
  private initialized = false;

  constructor(
    private readonly file: string,
    private readonly db?: Db
  ) {}

  /** Use the committed map when present, otherwise import both legacy file formats once. */
  async load(generationFor: (bindingId: string) => string | undefined) {
    let entries = new Map<string, SessionRecord>();
    try {
      const stored = this.read(this.db);
      if (stored) {
        this.initialized = true;
        return parseMap(stored.entries, true);
      }
      try {
        const raw = await readFile(this.file, 'utf-8');
        entries = parseMap(JSON.parse(raw) as unknown, false);
        for (const [key, record] of entries) {
          const generation = generationFor(key.split(':')[0]);
          if (generation !== undefined) record.generation = generation;
        }
      } catch (err) {
        if (err instanceof SyntaxError)
          logger.warn('BindingRouter: legacy session map is malformed, starting fresh');
        else if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
      const initial = this.db
        ?.insert(relayBindingSessionMap)
        .values({ id: LOCAL_MAP, entries: [...entries] })
        .onConflictDoNothing()
        .returning()
        .get();
      this.initialized = true;
      const authoritative = initial ?? this.read(this.db);
      return authoritative ? parseMap(authoritative.entries, true) : entries;
    } catch {
      logger.warn('BindingRouter: failed to load session map');
      return entries;
    }
  }

  /** Refresh the same authoritative record even when all private chats have been taken. */
  async save(entries: Map<string, SessionRecord>): Promise<void> {
    if (!this.db) return writeFileAtomic(this.file, JSON.stringify([...entries]));
    this.write(entries, this.db);
  }

  /** Commit fresh ownership within the transaction that inserts its runtime metadata. */
  commitFresh(
    tx: DbTransaction,
    entries: Map<string, SessionRecord>,
    key: string,
    record: SessionRecord
  ): void {
    const previous = this.read(tx);
    if (!previous) throw new Error('Relay session map is unavailable.');
    const owner = parseMap(previous.entries, true).get(key);
    if (owner && owner.generation === record.generation)
      throw new Error('Relay chat already owns a session.');
    this.write(entries, tx);
  }

  private read(db: Db | DbTransaction | undefined) {
    return db
      ?.select()
      .from(relayBindingSessionMap)
      .where(eq(relayBindingSessionMap.id, LOCAL_MAP))
      .get();
  }

  private write(entries: Map<string, SessionRecord>, db: Db | DbTransaction | undefined): void {
    if (!this.initialized || !db) throw new Error('Relay session map is unavailable.');
    try {
      const result = db
        .update(relayBindingSessionMap)
        .set({ entries: [...entries] })
        .where(eq(relayBindingSessionMap.id, LOCAL_MAP))
        .run();
      if (result.changes === 1) return;
    } catch {
      // A driver error can include the full SQL argument, which carries chat keys.
    }
    throw new Error('Relay session map is unavailable.');
  }
}

/** Joins creation and handoff for each chat key and publishes only owned entries. */
export class BindingSessions {
  entries = new Map<string, SessionRecord>();
  private inFlight = new Map<string, { generation?: string; completion: Promise<string> }>();
  private handoffs = new Map<string, Promise<void>>();
  private readonly persistence: BindingSessionMapPersistence;

  constructor(
    file: string,
    db: Db | undefined,
    private readonly capacity: number
  ) {
    this.persistence = new BindingSessionMapPersistence(file, db);
  }

  /** Recover the bounded ordered map before accepting any inbound messages. */
  async load(generationFor: (bindingId: string) => string | undefined): Promise<void> {
    this.entries = await this.persistence.load(generationFor);
  }

  /** Persist activity updates, evictions or removals. */
  save(): Promise<void> {
    return this.persistence.save(this.entries);
  }

  /** Retire a moved binding's previous sessions while preserving its current generation. */
  async clearEarlierSessions(bindingId: string, generation: string | undefined): Promise<number> {
    let removed = 0;
    for (const [key, record] of this.entries) {
      if (key.startsWith(`${bindingId}:`) && (!generation || record.generation !== generation)) {
        this.entries.delete(key);
        removed++;
      }
    }
    if (removed > 0) {
      try {
        await this.save();
      } catch (err) {
        logger.warn(
          'BindingRouter: failed to persist session map after a binding move, will retry on next write',
          err
        );
      }
    }
    return removed;
  }

  /** Adoption waits for the original owner operation before taking the entry. */
  pending(key: string): Promise<string> | undefined {
    return this.inFlight.get(key)?.completion;
  }

  /** Wait on the exact chat if the bridge is taking its private session. */
  handoff(bindingId: string, chatId: string): Promise<void> | undefined {
    return this.handoffs.get(`${bindingId}:chat:${chatId}`);
  }

  /** Hold the private chat key until the bridge has finished adopting and flipping the binding. */
  async withHandoff<T>(bindingId: string, chatId: string, work: () => Promise<T>): Promise<T> {
    const key = `${bindingId}:chat:${chatId}`;
    const turn = (this.handoffs.get(key) ?? Promise.resolve()).then(work);
    const finished = turn.then(
      () => undefined,
      () => undefined
    );
    this.handoffs.set(key, finished);
    try {
      return await turn;
    } finally {
      if (this.handoffs.get(key) === finished) this.handoffs.delete(key);
    }
  }

  /**
   * The chat kept under a key, when a message there would go to it.
   *
   * @param key - The session-map key; `undefined` for the stateless strategy.
   * @param generation - The connection's current generation, when it has one.
   */
  kept(key: string | undefined, generation: string | undefined): string | undefined {
    const record = key === undefined ? undefined : this.entries.get(key);
    return record && (!generation || record.generation === generation)
      ? record.sessionId
      : undefined;
  }

  /** Bind a fresh chat under the current route generation. Only keyed sessions share an owner. */
  async getOrCreate(
    key: string | undefined,
    generation: string | undefined,
    assertCurrent: (agentPath?: string, requireSaved?: boolean) => void,
    create: (prepareBirth?: PrepareRelayBirth) => Promise<string>
  ): Promise<string> {
    assertCurrent();
    const prepareBirth: PrepareRelayBirth | undefined = generation
      ? (sessionId, runtime, agentPath) =>
          this.prepareBirth(
            key,
            { sessionId, lastActivityAt: Date.now(), generation },
            runtime,
            agentPath,
            assertCurrent
          )
      : undefined;
    // Stateless messages each own a fresh UUID. Never join a concurrent creation or save a key.
    if (key === undefined) return create(prepareBirth);
    const pending = this.inFlight.get(key);
    if (pending && pending.generation === generation) {
      const sessionId = await pending.completion;
      assertCurrent();
      return sessionId;
    }

    const existing = this.entries.get(key);
    if (existing && this.kept(key, generation) !== undefined) {
      this.entries.delete(key);
      this.entries.set(key, existing);
      return existing.sessionId;
    }
    const completion = this.create(key, generation, assertCurrent, create, prepareBirth);
    this.inFlight.set(key, { generation, completion });
    try {
      const sessionId = await completion;
      assertCurrent();
      return sessionId;
    } finally {
      if (this.inFlight.get(key)?.completion === completion) this.inFlight.delete(key);
    }
  }

  private async create(
    key: string,
    generation: string | undefined,
    assertCurrent: () => void,
    create: (prepareBirth?: PrepareRelayBirth) => Promise<string>,
    prepareBirth?: PrepareRelayBirth
  ): Promise<string> {
    const sessionId = await create(prepareBirth);
    assertCurrent();
    if (this.entries.get(key)?.sessionId === sessionId) return sessionId;
    this.set(this.entries, key, { sessionId, lastActivityAt: Date.now(), generation });
    try {
      await this.save();
    } catch (err) {
      logger.warn('BindingRouter: failed to persist session map, will retry on next write', err);
    }
    return sessionId;
  }

  private prepareBirth(
    key: string | undefined,
    record: SessionRecord,
    runtime: string,
    agentPath: string,
    assertRoute: (agentPath: string, requireSaved?: boolean) => void
  ): PreparedRelayBirth {
    const assertCurrent = () => assertRoute(agentPath);
    let committed: Map<string, SessionRecord> | undefined;
    return {
      kind: 'relay-binding',
      stateless: key === undefined,
      assertCurrent,
      commitOwner: (tx, identity) => {
        assertRoute(agentPath, true);
        if (
          identity.sessionId !== record.sessionId ||
          identity.runtime !== runtime ||
          identity.agentPath !== agentPath
        )
          throw new Error('Relay chat runtime identity changed during session creation.');
        if (key === undefined) return;
        const entries = new Map(this.entries);
        this.set(entries, key, record);
        this.persistence.commitFresh(tx, entries, key, record);
        committed = entries;
      },
      publish: () => {
        if (committed) this.entries = committed;
      },
    };
  }

  private set(entries: Map<string, SessionRecord>, key: string, record: SessionRecord): void {
    entries.delete(key);
    entries.set(key, record);
    const excess = entries.size - this.capacity;
    if (excess <= 0) return;
    const keys = entries.keys();
    for (let i = 0; i < excess; i++) {
      const oldest = keys.next().value;
      if (oldest) entries.delete(oldest);
    }
    logger.info(`BindingRouter: evicted ${excess} oldest session mapping(s)`);
  }
}

/**
 * Describe one session-map entry without guessing what its key means.
 *
 * The key is `bindingId:(chat|user):id`, and the middle segment is the whole
 * point: read blindly, a per-user session's person id was reported as a chat id
 * and messages addressed to it went to the wrong conversation.
 *
 * @param key - The session-map key.
 * @param record - What the router remembers about that session.
 */
export function describeSession(key: string, record: SessionRecord): BindingSessionEntry {
  const parts = key.split(':');
  const scope = parts[1] === 'user' ? 'user' : 'chat';
  // Ids can contain colons (Slack thread keys do), so the tail is rejoined.
  const id = parts.length >= 3 ? parts.slice(2).join(':') : 'unknown';
  return {
    key,
    scope,
    ...(scope === 'user' ? { userId: id } : { chatId: id }),
    sessionId: record.sessionId,
    lastActivityAt: record.lastActivityAt,
  };
}

/**
 * The send store: the only code that reads or writes `agent_send_seats` and
 * `agent_sends` (spec `send-to-an-agent` §4.6, §6.1).
 *
 * The seat rule: one chat for each caller, agent and conversation key. A seat
 * is inserted or read before any chat is opened, so two sends with one key
 * land in one chat whatever their order (P35); a send with no key gets a new
 * chat and a new row. A kept chat that can no longer be used is replaced by a
 * conditional update on the old id, so a chat that changed in between is not
 * used. The words of every send are kept from acceptance, and read back as the
 * space face's `agent-send` word source.
 *
 * Every write is one synchronous `better-sqlite3` transaction: `immediate` on
 * its own, a savepoint inside one already open on the connection, so a seat,
 * its send and the run they start commit together (§4.5 step 9). It answers in
 * its own types, never Drizzle rows, and refuses with a {@link SendStoreError}
 * that writes nothing.
 *
 * @module services/runs/sends/send-store
 */
import { monotonicFactory } from 'ulidx';
import { agentSends, agentSendSeats, and, count, eq, inArray, turnRuns, type Db } from '@dorkos/db';
import type { DirectSendCaller } from '@dorkos/shared/turn-port';
import type { WordSource } from '../turn-port.js';

/** Why the store refused a write. */
type SendStoreErrorCode = 'invalid_seat' | 'invalid_send' | 'seat_moved';

/** A write the store refused; nothing was saved. */
class SendStoreError extends Error {
  /**
   * Refuse a write.
   *
   * @param code - Which rule it broke.
   * @param message - What was wrong, for the log.
   */
  constructor(
    readonly code: SendStoreErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'SendStoreError';
  }
}

/** Who is calling, as the server worked it out (§6.2). */
interface SendCaller {
  /** The kind of caller. */
  kind: DirectSendCaller;
  /** `<kind>:<id>`, from the credential only. */
  key: string;
}

/** One seat: the chat a caller's conversation with an agent lives in. */
export interface AgentSendSeat {
  id: string;
  agentId: string;
  caller: SendCaller;
  /** Null for a send with no conversation key. */
  conversationKey: string | null;
  sessionId: string;
  createdAt: string;
  lastUsedAt: string;
}

/** What {@link AgentSendStore.claimSeat} needs. */
export interface SeatClaim {
  agentId: string;
  caller: SendCaller;
  /** The caller's key, or null for a new conversation. */
  conversationKey: string | null;
  /** A fresh chat id, used only where this call needs a new chat. */
  mintChat: () => string;
  /**
   * Whether a kept chat can still be used (§6.3): the computer side's facts,
   * read before the transaction. A chat that is gone, or bound where the agent
   * no longer runs, answers false.
   */
  usable: (sessionId: string) => boolean;
}

/** The seat a send uses, and whether its chat is one this call minted. */
export interface SeatAnswer {
  seat: AgentSendSeat;
  /** True when the chat is new: the computer face opens it when the run is handed over. */
  opened: boolean;
}

/** A send to save. */
export interface NewAgentSend {
  /** The run it starts. */
  runId: string;
  /** The seat {@link AgentSendStore.claimSeat} answered, in the same transaction. */
  seat: AgentSendSeat;
  /** `sendRequestHash` of the request as sent. */
  requestHash: string;
  /** The words, as the agent will read them. */
  content: string;
  /** An id minted beforehand (it goes in the run's `source_ref`); minted here otherwise. */
  id?: string;
}

/** A saved send. */
export interface AgentSend {
  id: string;
  runId: string;
  seatId: string;
  agentId: string;
  caller: SendCaller;
  conversationKey: string | null;
  sessionId: string;
  requestHash: string;
  content: string;
  createdAt: string;
}

const REQUEST_HASH = /^[0-9a-f]{64}$/;

/** The run statuses that count against a caller's runs not yet ended (§10.4). */
const OPEN_RUN_STATUSES = ['queued', 'starting', 'started', 'running'] as const;

/** The store's options. */
export interface AgentSendStoreOptions {
  /** Epoch ms now; `Date.now` by default. */
  now?: () => number;
}

/** The seat table and the sends it holds. See the module doc. */
export class AgentSendStore {
  private readonly now: () => number;
  private readonly ulid = monotonicFactory();

  /**
   * Open the store on the machine store's connection.
   *
   * @param db - The machine store.
   * @param opts - The clock, for tests.
   */
  constructor(
    private readonly db: Db,
    opts: AgentSendStoreOptions = {}
  ) {
    this.now = opts.now ?? Date.now;
  }

  /**
   * Run `fn` as one immediate transaction, or inside the one already open.
   *
   * @param fn - The reads and writes.
   */
  transaction<T>(fn: () => T): T {
    return this.db.transaction(() => fn(), { behavior: 'immediate' });
  }

  /** A fresh id for a send, to name it in the run's `source_ref` before it is saved. */
  newId(): string {
    return this.ulid(this.now());
  }

  /**
   * The seat rule (§6.1): with no conversation key, a new chat and a new row;
   * with one, insert the row with a freshly minted chat doing nothing on a
   * conflict, then read the row that holds the key. A kept chat that cannot be
   * used is replaced by a conditional update on its old id, and the row read
   * again. The chat is always the one under the row that won.
   *
   * @param claim - The agent, the caller, the key and the chat facts.
   * @throws {SendStoreError} `invalid_seat` when the caller or the key is malformed.
   */
  claimSeat(claim: SeatClaim): SeatAnswer {
    checkSeat(claim);
    return this.transaction(() => {
      const at = new Date(this.now()).toISOString();
      const minted = claim.mintChat();
      const id = this.ulid(this.now());
      this.db
        .insert(agentSendSeats)
        .values({
          id,
          agentId: claim.agentId,
          callerKind: claim.caller.kind,
          callerKey: claim.caller.key,
          conversationKey: claim.conversationKey,
          sessionId: minted,
          createdAt: at,
          lastUsedAt: at,
        })
        .onConflictDoNothing()
        .run();
      const won =
        claim.conversationKey === null
          ? this.seatById(id)
          : this.seatByKey(claim, claim.conversationKey);
      if (!won) throw new SendStoreError('invalid_seat', 'The seat was not saved.');
      if (won.id === id) return { seat: won, opened: true };
      if (claim.usable(won.sessionId)) {
        this.db
          .update(agentSendSeats)
          .set({ lastUsedAt: at })
          .where(eq(agentSendSeats.id, won.id))
          .run();
        return { seat: { ...won, lastUsedAt: at }, opened: false };
      }
      const fresh = claim.mintChat();
      const moved = this.db
        .update(agentSendSeats)
        .set({ sessionId: fresh, lastUsedAt: at })
        .where(and(eq(agentSendSeats.id, won.id), eq(agentSendSeats.sessionId, won.sessionId)))
        .run();
      const now = this.seatById(won.id);
      if (!now) throw new SendStoreError('invalid_seat', 'The seat was not saved.');
      return { seat: now, opened: moved.changes === 1 && now.sessionId === fresh };
    });
  }

  /**
   * Save a send's words beside the seat it used (§4.6), inside the transaction
   * that claimed the seat and saves the run.
   *
   * @param send - The run, the seat, the request hash and the rendered words.
   * @throws {SendStoreError} `invalid_send` for a malformed send, `seat_moved`
   *   when the seat no longer names the chat it was answered with.
   */
  record(send: NewAgentSend): AgentSend {
    if (send.runId.length === 0 || send.content.length === 0) {
      throw new SendStoreError('invalid_send', 'A send names its run and has words.');
    }
    if (!REQUEST_HASH.test(send.requestHash)) {
      throw new SendStoreError('invalid_send', 'A send’s request hash is a SHA-256 in hex.');
    }
    return this.transaction(() => {
      const seat = this.seatById(send.seat.id);
      if (!seat || seat.sessionId !== send.seat.sessionId) {
        throw new SendStoreError('seat_moved', 'The seat no longer names this chat.');
      }
      const row = {
        id: send.id ?? this.ulid(this.now()),
        runId: send.runId,
        seatId: seat.id,
        agentId: seat.agentId,
        callerKey: seat.caller.key,
        callerKind: seat.caller.kind,
        conversationKey: seat.conversationKey,
        sessionId: seat.sessionId,
        requestHash: send.requestHash,
        content: send.content,
        createdAt: new Date(this.now()).toISOString(),
      };
      this.db.insert(agentSends).values(row).run();
      return toSend(row);
    });
  }

  /**
   * One send by id.
   *
   * @param id - The send's id.
   */
  get(id: string): AgentSend | undefined {
    const row = this.db.select().from(agentSends).where(eq(agentSends.id, id)).get();
    return row ? toSend(row) : undefined;
  }

  /**
   * The send that started a run: how a repeat compares its request hash (§4.6).
   *
   * @param runId - The run.
   */
  ofRun(runId: string): AgentSend | undefined {
    const row = this.db.select().from(agentSends).where(eq(agentSends.runId, runId)).get();
    return row ? toSend(row) : undefined;
  }

  /**
   * The send whose run a start key made: how a repeat finds the first call (§4.6).
   *
   * @param startKey - `send:<caller key>:<idempotency key>`.
   */
  byStartKey(startKey: string): AgentSend | undefined {
    const row = this.db
      .select({ send: agentSends })
      .from(agentSends)
      .innerJoin(turnRuns, eq(turnRuns.id, agentSends.runId))
      .where(eq(turnRuns.startKey, startKey))
      .get();
    return row ? toSend(row.send) : undefined;
  }

  /**
   * How many of a caller's sends have runs that have not ended (§10.4): queued,
   * starting or running, across all agents.
   *
   * @param callerKey - The caller key.
   */
  openRunsOf(callerKey: string): number {
    const row = this.db
      .select({ open: count() })
      .from(agentSends)
      .innerJoin(turnRuns, eq(turnRuns.id, agentSends.runId))
      .where(
        and(eq(agentSends.callerKey, callerKey), inArray(turnRuns.status, [...OPEN_RUN_STATUSES]))
      )
      .get();
    return row?.open ?? 0;
  }

  /**
   * The seat of a kept chat for a caller's conversation, before any transaction:
   * what the handler reads the chat's facts for (§4.5 step 8).
   *
   * @param agentId - The agent.
   * @param callerKey - The caller key.
   * @param conversationKey - The conversation key.
   */
  keptSeat(agentId: string, callerKey: string, conversationKey: string): AgentSendSeat | undefined {
    const row = this.db
      .select()
      .from(agentSendSeats)
      .where(
        and(
          eq(agentSendSeats.agentId, agentId),
          eq(agentSendSeats.callerKey, callerKey),
          eq(agentSendSeats.conversationKey, conversationKey)
        )
      )
      .get();
    return row ? toSeat(row) : undefined;
  }

  /**
   * The seat of a chat a send opened: who opened it (§6.4).
   *
   * @param sessionId - The chat.
   */
  seatOfChat(sessionId: string): AgentSendSeat | undefined {
    const row = this.db
      .select()
      .from(agentSendSeats)
      .where(eq(agentSendSeats.sessionId, sessionId))
      .get();
    return row ? toSeat(row) : undefined;
  }

  private seatById(id: string): AgentSendSeat | undefined {
    const row = this.db.select().from(agentSendSeats).where(eq(agentSendSeats.id, id)).get();
    return row ? toSeat(row) : undefined;
  }

  private seatByKey(claim: SeatClaim, conversationKey: string): AgentSendSeat | undefined {
    const row = this.db
      .select()
      .from(agentSendSeats)
      .where(
        and(
          eq(agentSendSeats.agentId, claim.agentId),
          eq(agentSendSeats.callerKey, claim.caller.key),
          eq(agentSendSeats.conversationKey, conversationKey)
        )
      )
      .get();
    return row ? toSeat(row) : undefined;
  }
}

/**
 * The space face's `agent-send` word source: a send's run reads its words
 * from its row, after a restart too (§4.6). Its status is the run's. The
 * service that saves sends registers it on the port when it attaches, as a
 * mini app's send does (`extensions/agent-send/agent-send.ts`); the run
 * record's boot does not, since the computer side's imports reach it.
 *
 * @param store - The send store.
 */
export function agentSendWords(store: Pick<AgentSendStore, 'get'>): WordSource {
  return { read: (id) => store.get(id)?.content };
}

function checkSeat(claim: SeatClaim): void {
  const { caller, conversationKey } = claim;
  if (claim.agentId.length === 0) {
    throw new SendStoreError('invalid_seat', 'A seat names its agent.');
  }
  if (!caller.key.startsWith(`${caller.kind}:`) || caller.key.length <= caller.kind.length + 1) {
    throw new SendStoreError('invalid_seat', 'A caller key begins with its kind.');
  }
  if (conversationKey !== null && conversationKey.length === 0) {
    throw new SendStoreError('invalid_seat', 'A conversation key is null or has text.');
  }
}

type SeatRow = typeof agentSendSeats.$inferSelect;
type SendRow = typeof agentSends.$inferSelect;

function toSeat(row: SeatRow): AgentSendSeat {
  return {
    id: row.id,
    agentId: row.agentId,
    caller: { kind: row.callerKind, key: row.callerKey },
    conversationKey: row.conversationKey,
    sessionId: row.sessionId,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
  };
}

function toSend(row: SendRow): AgentSend {
  return {
    id: row.id,
    runId: row.runId,
    seatId: row.seatId,
    agentId: row.agentId,
    caller: { kind: row.callerKind, key: row.callerKey },
    conversationKey: row.conversationKey,
    sessionId: row.sessionId,
    requestHash: row.requestHash,
    content: row.content,
    createdAt: row.createdAt,
  };
}

/**
 * Sends the outbox to the home (spec `space-computer-contract` §5.7 and §7.2,
 * step W14): one entry in flight per lane (each run, and the records with no
 * run), the next only after the last was answered, so the home reads a run's
 * facts and records in the order they were made.
 *
 * - The home's answer (`{ ok: true }`) deletes the entry. It is the same for a
 *   report written, refused or repeated, so this side never learns which.
 * - **No answer** (the connection dropped, the call timed out, the home was
 *   busy or failed) keeps the entry, and it goes again with the same id: the
 *   home's receipt makes a repeat write nothing.
 * - **A home that did not agree the feature** keeps every entry, and sends
 *   nothing until a connection that did.
 * - **A home that could not read an entry** is a bug or a version skew: a
 *   record is then dropped, as a refused record is; a fact is never dropped,
 *   nor a record that marks its chat, so its lane stops, its run stays owed, and the home decides nothing about
 *   it (step W17 decides a run owed for good).
 *
 * The sender is attached to a connection once the home answered its first
 * status, and detached when it closes; a write while attached wakes it.
 *
 * @module services/core/session-relay/wire-clients/outbox/outbox-sender
 */
import type { RelayError } from '@dorkos/shared/session-relay';
import type { RecordsPutCall, RunFactCall } from '@dorkos/shared/wire/records';
import { logger } from '../../../../../lib/logger.js';
import { raisesOutsideMark, type ComputerOutbox, type OutboxEntry } from './outbox-store.js';

/** How long to wait before trying an entry the home did not answer, while still connected. */
const OUTBOX_RETRY_MS = 5_000;

/** Most lanes with an entry on its way at once: the computer's own call cap. */
const OUTBOX_MAX_LANES_IN_FLIGHT = 16;

/** One report call to the home, and how it came out. Never rejects. */
export type OutboxCall = (
  call: RecordsPutCall | RunFactCall
) => Promise<{ ok: true; body: unknown } | { ok: false; error: RelayError }>;

/** What a refusal means for the entry. */
type Refusal = 'retry' | 'unagreed' | 'unreadable';

/** Read a refusal: the home could not read it, did not agree it, or did not answer. */
function refusalOf(error: RelayError): Refusal {
  if (error.code === 'needs_update') return error.feature !== undefined ? 'unagreed' : 'unreadable';
  return error.code === 'invalid' ? 'unreadable' : 'retry';
}

/** The lane an entry goes in. */
const laneOf = (entry: OutboxEntry) => entry.runId ?? '';

/** Sends one computer's outbox, one connection at a time. */
export class OutboxSender {
  private call: OutboxCall | null = null;
  private readonly inFlight = new Set<string>();
  private readonly stopped = new Set<string>();
  /** Lanes the home did not answer, held until the retry timer fires. */
  private readonly waiting = new Set<string>();
  /** Whether a kick stopped at the cap, so a lane freeing up kicks again. */
  private capped = false;
  private retry: ReturnType<typeof setTimeout> | null = null;

  /**
   * Hold the outbox.
   *
   * @param outbox - The computer's outbox.
   * @param retryMs - How long before trying again; injectable for tests.
   * @param onAnswered - Told of each entry the home answered, once it is gone from the outbox.
   */
  constructor(
    private readonly outbox: ComputerOutbox,
    private readonly retryMs = OUTBOX_RETRY_MS,
    private readonly onAnswered: (entry: OutboxEntry) => void = () => {}
  ) {}

  /**
   * Start sending on a connection the home has answered.
   *
   * @param call - Make one report call on it.
   */
  attach(call: OutboxCall): void {
    this.call = call;
    // A new connection may be a newer home: a lane an older one could not read goes again.
    this.stopped.clear();
    this.kick();
  }

  /** The connection ended: nothing more goes until the next one. */
  detach(): void {
    this.call = null;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    this.waiting.clear();
    this.capped = false;
  }

  /**
   * Send every lane's oldest entry that is not already on its way, at most
   * {@link OUTBOX_MAX_LANES_IN_FLIGHT} at once, so a long outage drains in
   * steps rather than all at once.
   */
  kick(): void {
    const call = this.call;
    if (!call) return;
    let heads: OutboxEntry[];
    try {
      heads = this.outbox.heads();
    } catch (error) {
      logger.warn('[SessionRelay] the outbox could not be read', { error: (error as Error).name });
      return this.retryLater();
    }
    for (const entry of heads) {
      const lane = laneOf(entry);
      if (this.inFlight.has(lane) || this.stopped.has(lane) || this.waiting.has(lane)) continue;
      if (this.inFlight.size >= OUTBOX_MAX_LANES_IN_FLIGHT) {
        this.capped = true;
        return;
      }
      this.inFlight.add(lane);
      void this.send(call, entry)
        .catch((error: unknown) => {
          // A store that failed keeps the entry; it goes again later.
          logger.warn('[SessionRelay] an outbox entry could not be settled', {
            id: entry.id,
            error: (error as Error).name,
          });
          this.retryLater(lane);
          return false;
        })
        .then((next) => {
          // The lane is free before the next entry is looked for.
          this.inFlight.delete(lane);
          if (next || this.capped) {
            this.capped = false;
            this.kick();
          }
        });
    }
  }

  /** Send one entry; `true` when its lane may send its next entry now. */
  private async send(call: OutboxCall, entry: OutboxEntry): Promise<boolean> {
    const report: RecordsPutCall | RunFactCall =
      entry.kind === 'fact'
        ? {
            op: 'run.fact',
            id: entry.id,
            bootId: entry.bootId,
            fact: entry.body as RunFactCall['fact'],
          }
        : {
            op: 'records.put',
            id: entry.id,
            bootId: entry.bootId,
            record: entry.body as RecordsPutCall['record'],
          };
    const outcome = await call(report);
    // An answer from a connection that ended is not acted on; the entry goes again on the next,
    // and the home's receipt makes the repeat write nothing.
    if (this.call !== call) return false;
    if (outcome.ok) {
      this.outbox.remove(entry.id);
      this.onAnswered(entry);
      return true;
    }
    const refusal = refusalOf(outcome.error);
    if (refusal === 'unagreed') {
      logger.info('[SessionRelay] the home does not take reports yet; the outbox waits', {
        feature: outcome.error.feature,
      });
      this.detach();
      return false;
    }
    if (refusal === 'unreadable') return this.unreadable(entry);
    this.retryLater(laneOf(entry));
    return false;
  }

  /** The home could not read an entry: a record goes; a fact, or a mark, stops its lane. */
  private unreadable(entry: OutboxEntry): boolean {
    logger.warn('[SessionRelay] the home could not read a report', {
      kind: entry.kind,
      id: entry.id,
      runId: entry.runId,
    });
    if (entry.kind === 'record' && !raisesOutsideMark(entry.body)) {
      this.outbox.remove(entry.id);
      return true;
    }
    this.stopped.add(laneOf(entry));
    return false;
  }

  /** Hold a lane, or the whole outbox, and try again after the retry delay. */
  private retryLater(lane?: string): void {
    if (lane !== undefined) this.waiting.add(lane);
    if (this.retry) return;
    this.retry = setTimeout(() => {
      this.retry = null;
      this.waiting.clear();
      this.kick();
    }, this.retryMs);
    (this.retry as { unref?: () => void }).unref?.();
  }
}

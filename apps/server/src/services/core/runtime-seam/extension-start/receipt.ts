import { and, eq, extensionStartReceipts, isNull, type Db, type DbTransaction } from '@dorkos/db';
import { InterruptReceiptSchema, type InterruptReceipt } from '@dorkos/shared/schemas';

type Destination = Readonly<{ spaceId: string; computerId: string }>;

/** An extension start already authorized for the local computer by the private turn port. */
export type VerifiedExtensionStart = Destination &
  Readonly<{
    extensionId: string;
    sessionId: string;
    runId: string;
    attempt: number;
    generation: string;
  }>;

type State = (typeof extensionStartReceipts.$inferSelect)['state'];

function confirmedStop(value: unknown): InterruptReceipt | undefined {
  const parsed = InterruptReceiptSchema.safeParse(value);
  if (!parsed.success || !parsed.data.runtime.trim()) return undefined;
  const { outcome } = parsed.data;
  return outcome === 'acked' || outcome === 'closed' ? parsed.data : undefined;
}

/** First-bind capability from this receipt owner; it can consume only its exact offer. */
export interface ExtensionStartBindingBirth {
  readonly kind: 'extension-start';
  readonly sessionId: string;
  consume(tx: DbTransaction): boolean;
  /** Claim the send. Only a clean hold of this invocation can release its claim. */
  claimSend?: (runId: string) => false | (() => void);
}

const exactReceipt = (start: VerifiedExtensionStart) =>
  and(
    eq(extensionStartReceipts.sessionId, start.sessionId),
    eq(extensionStartReceipts.generation, start.generation),
    eq(extensionStartReceipts.spaceId, start.spaceId),
    eq(extensionStartReceipts.computerId, start.computerId),
    eq(extensionStartReceipts.extensionId, start.extensionId),
    eq(extensionStartReceipts.runId, start.runId),
    eq(extensionStartReceipts.attempt, start.attempt)
  );

/** Retains the result independently of native chat ids or live dispatcher state. */
export class ExtensionStartReceipts {
  private readonly destination: Destination;

  constructor(
    private readonly db: Db,
    destination: Destination
  ) {
    this.destination = { spaceId: destination.spaceId, computerId: destination.computerId };
  }

  /** Record one verified offer, or return what this computer already decided for it. */
  offer(start: VerifiedExtensionStart): State | 'conflict' {
    return this.record(start, 'offered');
  }

  /** Report only a committed decision about this exact offer. */
  outcome(start: VerifiedExtensionStart): 'consumed' | 'revoked' | undefined {
    if (!this.owns(start) || this.db.$client.inTransaction) return undefined;
    const row = this.db.select().from(extensionStartReceipts).where(exactReceipt(start)).get();
    return row?.state === 'offered' ? undefined : row?.state;
  }

  /** Read a committed interrupt confirmation, independent of the live stopper. */
  stopped(start: VerifiedExtensionStart): InterruptReceipt | undefined {
    if (!this.owns(start) || this.db.$client.inTransaction) return undefined;
    const row = this.db.select().from(extensionStartReceipts).where(exactReceipt(start)).get();
    return row?.state === 'consumed' ? confirmedStop(row.stopReceipt) : undefined;
  }

  /** Keep the first confirmation for a consumed offer before answering the source. */
  confirmStop(
    start: VerifiedExtensionStart,
    result: InterruptReceipt
  ): InterruptReceipt | undefined {
    const receipt = confirmedStop(result);
    if (!receipt || !this.owns(start) || this.db.$client.inTransaction) return undefined;
    this.db
      .update(extensionStartReceipts)
      .set({ stopReceipt: receipt })
      .where(
        and(
          exactReceipt(start),
          eq(extensionStartReceipts.state, 'consumed'),
          isNull(extensionStartReceipts.stopReceipt)
        )
      )
      .run();
    return this.stopped(start);
  }

  /** Revoke an exact offer, including when retirement is the first delivery. */
  retire(start: VerifiedExtensionStart): 'revoked' | 'consumed' | 'withdrawn' | 'conflict' {
    const state = this.record(start, 'revoked');
    if (state === 'offered') throw new Error('Retirement left the extension start offered');
    if (state !== 'consumed') return state;
    // Birth stays consumed. Only a participating first send can be withdrawn.
    if (this.decideSend(start, 'withdrawn')) return 'withdrawn';
    const row = this.db.select().from(extensionStartReceipts).where(exactReceipt(start)).get();
    if (row?.state !== 'consumed' || row.firstSend === 'ready') return 'conflict';
    return row.firstSend === 'withdrawn' ? 'withdrawn' : state;
  }

  /** Prepare an exact first-bind write. The SQLite transaction rechecks the offer. */
  binding(start: VerifiedExtensionStart, current?: () => boolean): ExtensionStartBindingBirth {
    if (!this.owns(start)) throw new Error('The extension start names a different destination');
    const offered = and(exactReceipt(start), eq(extensionStartReceipts.state, 'offered'));
    return {
      kind: 'extension-start',
      sessionId: start.sessionId,
      consume: (tx) =>
        (!current || current()) &&
        tx
          .update(extensionStartReceipts)
          .set({ state: 'consumed', firstSend: current ? 'ready' : null })
          .where(offered)
          .run().changes === 1,
      ...(current
        ? {
            claimSend: (runId: string) => {
              if (runId !== start.runId || !current() || !this.decideSend(start, 'attempted'))
                return false;
              // Only this invocation can rearm. A reopened receipt has no such callback.
              let released = false;
              return () => {
                if (released) return;
                released = true;
                if (current()) this.decideSend(start, 'ready');
              };
            },
          }
        : {}),
    };
  }

  /** One committed winner. An attempt is never evidence that a turn started. */
  private decideSend(
    start: VerifiedExtensionStart,
    firstSend: 'ready' | 'attempted' | 'withdrawn'
  ) {
    if (!this.owns(start) || this.db.$client.inTransaction) return false;
    return (
      this.db
        .update(extensionStartReceipts)
        .set({ firstSend })
        .where(
          and(
            exactReceipt(start),
            eq(extensionStartReceipts.state, 'consumed'),
            eq(extensionStartReceipts.firstSend, firstSend === 'ready' ? 'attempted' : 'ready'),
            isNull(extensionStartReceipts.stopReceipt)
          )
        )
        .run().changes === 1
    );
  }

  private owns(start: VerifiedExtensionStart): boolean {
    return (
      start.spaceId === this.destination.spaceId && start.computerId === this.destination.computerId
    );
  }

  private record(start: VerifiedExtensionStart, state: 'offered' | 'revoked'): State | 'conflict' {
    if (!this.owns(start)) return 'conflict';
    if (this.db.$client.inTransaction)
      throw new Error('Extension start receipt must own its commit');
    return this.db.transaction(
      (tx) => {
        const exact = exactReceipt(start);
        const current = tx.select().from(extensionStartReceipts).where(exact).get();
        if (!current) {
          const inserted = tx
            .insert(extensionStartReceipts)
            .values({ ...start, state, stopReceipt: null })
            .onConflictDoNothing()
            .run();
          return inserted.changes === 1 ? state : 'conflict';
        }
        if (current.state !== 'offered' || state === 'offered') return current.state;
        const updated = tx.update(extensionStartReceipts).set({ state }).where(exact).run();
        if (updated.changes !== 1) throw new Error('The extension start retirement was not stored');
        return state;
      },
      { behavior: 'immediate' }
    );
  }
}

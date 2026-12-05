import { randomUUID } from 'node:crypto';
import {
  and,
  eq,
  extensionStartIntents,
  gt,
  isNotNull,
  isNull,
  sessionStartedBy,
  type Db,
  type SQL,
} from '@dorkos/db';
import { InterruptReceiptSchema } from '@dorkos/shared/schemas';
import { HOST_ID_PATTERN, type SpaceComputerKind } from '@dorkos/shared/space-computers';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import type { ComputerTurnPort, ExtensionStartHandover } from '../../session/turn-port/index.js';
import type { RunRecord } from '../index.js';
import type { TurnRun } from '../run-types.js';
import {
  writeStopRequest,
  writeStopReceipt,
  type StopRequestRef,
  type StartWithdrawal,
} from '../run-stops.js';

type Intent = typeof extensionStartIntents.$inferSelect;
type Start = Parameters<ExtensionStartHandover['retire']>[0];
type Outcome = 'revoked' | 'consumed' | 'withdrawn';
type State = Intent['state'];

/** Maximum number of original decisions to revisit from each index per worker pass. */
export const EXTENSION_START_PAGE = 100;

function isOutcome(value: string): value is Outcome {
  return value === 'revoked' || value === 'consumed' || value === 'withdrawn';
}

function offerOf(intent: Intent): Start {
  const { spaceId, computerId, sessionId, extensionId, generation, runId, attempt } = intent;
  return { spaceId, computerId, sessionId, extensionId, generation, runId, attempt };
}

function awaitingStop(run: TurnRun | undefined, start: Start, at: string): run is TurnRun {
  if (
    run?.attempt !== start.attempt ||
    run.origin?.kind !== 'extension-start' ||
    run.openedBy !== 'caller'
  )
    return false;
  if (
    run.status !== 'started' &&
    run.status !== 'running' &&
    run.status !== 'ended' &&
    run.status !== 'settled'
  )
    return false;
  const asked = run.endingDetail.stopRequests?.filter((r) => r.via === 'stop' && r.at === at);
  return asked?.length === 1 && asked[0]?.outcome === undefined;
}

function atDestination(computer: ExtensionStartHandover, start: Start): boolean {
  const here = computer.current();
  return here?.spaceId === start.spaceId && here.computerId === start.computerId;
}

function sameStart(a: Start, b: Start): boolean {
  return (
    a.spaceId === b.spaceId &&
    a.computerId === b.computerId &&
    a.sessionId === b.sessionId &&
    a.extensionId === b.extensionId &&
    a.generation === b.generation &&
    a.runId === b.runId &&
    a.attempt === b.attempt
  );
}

/** The space's original extension start, kept across turn expiry and chat rekey. */
export class ExtensionStartIntents {
  constructor(
    private readonly db: Db,
    private readonly record: Pick<RunRecord, 'starts' | 'store' | 'effects'>,
    private readonly spaceId = '',
    private readonly computers?: {
      get(
        id: string
      ): { id: string; kind: SpaceComputerKind; unlinkedAt: string | null } | undefined;
    }
  ) {}

  // Both IDs are canonical ULIDs. A channel ID or linked computer is not proof
  // that this home's computer owns the destination of this local start.
  private localComputer(face: ComputerTurnPort | undefined): string | undefined {
    const here = face?.extensionStart?.current();
    if (
      !HOST_ID_PATTERN.test(this.spaceId) ||
      here?.spaceId !== this.spaceId ||
      !HOST_ID_PATTERN.test(here.computerId)
    )
      return undefined;
    const own = this.computers?.get(here.computerId);
    return own?.kind === 'own' && own.unlinkedAt === null && own.id === here.computerId
      ? own.id
      : undefined;
  }

  /** Join a verified starter insert to the new run transaction. Never infer an old start. */
  starter(
    save: (sessionId: string, runId: string, attempt: number) => void,
    computer: (() => ComputerTurnPort | undefined) | undefined
  ) {
    return (sessionId: string, runId: string, attempt: number): void => {
      const run = this.record.store.get(runId, this.db);
      const computerId = this.localComputer(computer?.());
      if (
        !this.db.$client.inTransaction ||
        !computerId ||
        run?.origin?.kind !== 'extension-start' ||
        run.openedBy !== 'caller' ||
        run.status !== 'queued' ||
        run.sessionId !== sessionId ||
        run.attempt !== attempt ||
        attempt !== 1
      ) {
        throw new Error('Missing queued extension start or destination.');
      }
      const prior = this.db
        .select({ id: sessionStartedBy.sessionId })
        .from(sessionStartedBy)
        .where(eq(sessionStartedBy.sessionId, sessionId))
        .get();
      if (prior) throw new Error('Extension starter already exists.');
      save(sessionId, runId, attempt);
      const starter = this.db
        .select({ extensionId: sessionStartedBy.extensionId })
        .from(sessionStartedBy)
        .where(
          and(
            eq(sessionStartedBy.sessionId, sessionId),
            eq(sessionStartedBy.kind, 'extension'),
            isNull(sessionStartedBy.startedBySessionId),
            eq(sessionStartedBy.carried, false),
            eq(sessionStartedBy.extensionId, sessionStartedBy.originExtensionId)
          )
        )
        .get();
      if (!starter?.extensionId?.trim()) throw new Error('Missing extension starter.');
      const written = this.db
        .insert(extensionStartIntents)
        .values({
          spaceId: this.spaceId,
          computerId,
          sessionId,
          runId,
          attempt,
          extensionId: starter.extensionId,
          generation: randomUUID(),
          state: 'reserved',
        })
        .run();
      if (written.changes !== 1) throw new Error('Extension start was not reserved.');
    };
  }

  /**
   * Only for an admitted, reserved start. Ambiguity never becomes a refusal
   * in the ordinary worker or a terminal source decision. The caller must
   * acknowledge a returned outcome in its run transaction.
   */
  async handOver(request: TurnStartRequest, computer?: ExtensionStartHandover) {
    const pending = { outcome: 'pending' } as const;
    const original = this.get(request.runId);
    if (
      !computer ||
      !original ||
      request.origin.kind !== 'extension-start' ||
      request.sessionId !== original.sessionId ||
      request.attempt !== original.attempt
    )
      return pending;
    const start = offerOf(original);
    try {
      if (!atDestination(computer, start) || this.offer(start) !== 'offered') return pending;
      const reply = await computer.send(request, { ...start });
      if (!atDestination(computer, start) || !sameStart(start, reply.start)) return pending;
      return { ...reply, start };
    } catch {
      // A failed delivery may have committed remotely. The original offer survives.
      return pending;
    }
  }

  /** Recover the original offer by run, even when the chat has moved. */
  get(runId: string): Intent | undefined {
    if (!HOST_ID_PATTERN.test(this.spaceId)) return undefined;
    return this.db
      .select()
      .from(extensionStartIntents)
      .where(
        and(eq(extensionStartIntents.runId, runId), eq(extensionStartIntents.spaceId, this.spaceId))
      )
      .get();
  }

  /** Look up the original saved start and its display title within this space. */
  openingForChat(sessionId: string) {
    if (HOST_ID_PATTERN.test(this.spaceId))
      return this.record.store.openingExtensionStart(this.spaceId, sessionId);
  }

  /** Read this space's pending cancellations after restart, paging by the last run ID. */
  retiring(afterRunId = ''): Intent[] {
    return this.page(eq(extensionStartIntents.state, 'retiring'), afterRunId);
  }

  /** Resume a Stop after source restart even when the start effect has ended. */
  stopping(afterRunId = ''): Intent[] {
    return this.page(isNotNull(extensionStartIntents.pendingStopAt), afterRunId);
  }

  /** Read this chat's earlier pending Stop even when a later run is live. */
  pendingEndedStop(chatKey: string): TurnRun | undefined {
    if (!HOST_ID_PATTERN.test(this.spaceId)) return undefined;
    return this.record.store.pendingEndedExtensionStop(this.spaceId, chatKey);
  }

  private page(filter: SQL, afterRunId: string): Intent[] {
    if (!HOST_ID_PATTERN.test(this.spaceId)) return [];
    return this.db
      .select()
      .from(extensionStartIntents)
      .where(
        and(
          eq(extensionStartIntents.spaceId, this.spaceId),
          filter,
          gt(extensionStartIntents.runId, afterRunId)
        )
      )
      .orderBy(extensionStartIntents.runId)
      .limit(EXTENSION_START_PAGE)
      .all();
  }

  /** Mark the run as possibly sent before delivery, after ordinary admission. */
  offer(start: Start): State | 'conflict' {
    if (this.db.$client.inTransaction)
      throw new Error('Extension start offer must own its commit.');
    return this.change(start, (state) => {
      if (state !== 'reserved' && state !== 'offered') return state;
      const run = this.record.store.get(start.runId, this.db);
      return run?.status === 'queued' &&
        run.sessionId === start.sessionId &&
        run.origin?.kind === 'extension-start' &&
        run.attempt === start.attempt
        ? 'offered'
        : 'conflict';
    });
  }

  /** An unsent start can retire locally. After an offer, keep waiting for the computer. */
  retire(start: Start, why: string, by?: string): State | 'conflict' {
    if (!this.db.$client.inTransaction) throw new Error('Retirement requires a run transaction.');
    return this.change(
      start,
      (state, reason) => {
        if (state === 'reserved') {
          const run = this.record.store.get(start.runId);
          return run?.status === 'queued' && run.queueMessageId === null ? 'revoked' : 'retiring';
        }
        // Creation can precede turn admission. Its first Stop still needs
        // reconciliation, but a completed retirement must never reopen.
        if (state === 'consumed' && reason === null) return 'retiring';
        return state === 'offered' ? 'retiring' : state;
      },
      { retirementReason: why, retirementBy: by ?? null }
    );
  }

  /** A withdrawal or Stop cannot act on a different computer or a successor run. */
  withdraw(run: TurnRun, { why, by, detail }: StartWithdrawal): boolean {
    const { store, starts } = this.record;
    return store.transaction(() => {
      const now = store.get(run.id);
      const start = this.get(run.id);
      if (
        !start ||
        now?.attempt !== start.attempt ||
        now.attempt !== run.attempt ||
        now.openedBy !== 'caller' ||
        now.origin?.kind !== 'extension-start'
      )
        return false;
      if (now.status === 'queued' || now.status === 'starting')
        return starts.cancel(now.id, why, detail, by);
      if (now.status === 'started' || now.status === 'running') this.deferCancel(now, why, by);
      return false;
    });
  }

  /** Join an ordinary cancellation or recovery sweep to the original source decision. */
  deferCancel(run: TurnRun, why: string, by?: string): boolean {
    if (run.origin?.kind !== 'extension-start') return false;
    const start = this.get(run.id);
    if (!start) return false;
    if (start.attempt !== run.attempt || run.openedBy !== 'caller') return true;
    if (start.state === 'retiring') return true;
    if (start.state === 'revoked' || start.state === 'withdrawn') return false;
    const state = this.retire(start, why, by);
    if (state === 'conflict') throw new Error('The extension start changed during cancellation.');
    return state === 'retiring' || state === 'consumed';
  }

  /**
   * A revoked birth or a confirmed withdrawal before first send cancels the run.
   * Otherwise return a Stop request only when there are actual run facts.
   * A queued row still needs withdrawal, and a created chat may precede its
   * launch facts. Leave either pending for reconciliation.
   */
  async reconcileRetirement(
    runId: string,
    computer?: ExtensionStartHandover
  ): Promise<{ outcome: Outcome | 'pending'; stop?: StopRequestRef }> {
    const pending = { outcome: 'pending' } as const;
    const original = this.get(runId);
    if (!computer || original?.state !== 'retiring' || this.db.$client.inTransaction)
      return pending;
    const start = offerOf(original);
    let outcome: Outcome;
    try {
      if (!atDestination(computer, start)) return pending;
      const reply = await computer.retire({ ...start });
      if (!sameStart(start, reply.start) || !atDestination(computer, start)) return pending;
      if (!isOutcome(reply.outcome)) return pending;
      outcome = reply.outcome;
    } catch {
      // Losing an answer cannot undo the computer's decision. Retry the original.
      return pending;
    }
    const { store, starts } = this.record;
    return store.transaction(() => {
      const current = this.get(runId);
      const run = store.get(runId);
      if (
        current?.state !== 'retiring' ||
        current.retirementReason === null ||
        !sameStart(start, current) ||
        run?.attempt !== start.attempt ||
        run.origin?.kind !== 'extension-start' ||
        run.openedBy !== 'caller'
      )
        return pending;
      let stop: StopRequestRef | undefined;
      if (outcome !== 'consumed') {
        if (run.sessionId !== start.sessionId || run.queueMessageId !== null) return pending;
        if (run.status !== 'cancelled' && run.status !== 'queued' && run.status !== 'starting')
          return pending;
      } else if (run.status !== 'ended' && run.status !== 'settled') {
        // While starting the runtime can still hold without opening a turn.
        // Keep retirement replayable so that clean hold can yield a withdrawal.
        if (run.status !== 'started' && run.status !== 'running') return pending;
        stop = writeStopRequest(
          store,
          { runId },
          { via: 'stop', by: current.retirementBy ?? undefined }
        );
        if (!stop) return pending;
        this.setPendingStop(runId, stop.at);
        this.record.effects.announceWork();
      }
      if (this.acknowledge(start, outcome) !== outcome)
        throw new Error('The extension start changed during retirement.');
      // If ordinary cancellation cannot finish, both writes roll back.
      if (
        outcome !== 'consumed' &&
        run.status !== 'cancelled' &&
        !starts.cancel(run.id, current.retirementReason)
      )
        throw new Error('The extension run changed during cancellation.');
      store.noteChatChanged(run.sessionId);
      return { outcome, ...(stop ? { stop } : {}) };
    });
  }

  /** Deliver an outstanding Stop only to the consumed offer's original computer. */
  async deliverStop(runId: string, computer?: ExtensionStartHandover): Promise<boolean> {
    const intent = this.get(runId);
    const at = intent?.pendingStopAt;
    if (
      !computer ||
      !at ||
      intent?.state !== 'consumed' ||
      intent.retirementReason === null ||
      this.db.$client.inTransaction
    )
      return false;
    const start = offerOf(intent);
    const { store } = this.record;
    const run = store.get(runId);
    if (
      !awaitingStop(run, start, at) ||
      run.runtime === null ||
      run.runtimeTurnRef === null ||
      run.startedAt === null
    )
      return false;
    let outcome: 'acked' | 'closed';
    try {
      if (!atDestination(computer, start)) return false;
      // A turn that ended can only recover a receipt the computer already saved.
      const mode =
        run.status === 'started' || run.status === 'running' ? 'interrupt' : 'receipt-only';
      const reply = await computer.stop({ ...start }, mode);
      if (!reply || !atDestination(computer, start) || !sameStart(reply.start, start)) return false;
      const receipt = InterruptReceiptSchema.parse(reply.receipt);
      if (
        receipt.runtime !== run.runtime ||
        (receipt.outcome !== 'acked' && receipt.outcome !== 'closed')
      )
        return false;
      outcome = receipt.outcome;
    } catch {
      // Losing a reply leaves the original request outstanding. A missing
      // stopper on a later attempt cannot establish what ended this turn.
      return false;
    }
    return store.transaction(() => {
      const current = this.get(runId);
      const now = store.get(runId);
      if (
        current?.state !== 'consumed' ||
        current.retirementReason !== intent.retirementReason ||
        current.retirementBy !== intent.retirementBy ||
        current.pendingStopAt !== at ||
        !sameStart(current, start) ||
        !awaitingStop(now, start, at) ||
        now.runtime !== run.runtime ||
        now.sessionId !== run.sessionId ||
        now.runtimeTurnRef !== run.runtimeTurnRef ||
        now.startedAt !== run.startedAt
      )
        return false;
      writeStopReceipt(store, { runId, at, via: 'stop' }, { outcome });
      const saved = store
        .get(runId)
        ?.endingDetail.stopRequests?.some(
          (r) => r.at === at && r.via === 'stop' && r.outcome === outcome
        );
      if (!saved) throw new Error('The extension Stop receipt was not recorded.');
      this.setPendingStop(runId, null);
      return true;
    });
  }

  private setPendingStop(runId: string, pendingStopAt: string | null) {
    const written = this.db
      .update(extensionStartIntents)
      .set({ pendingStopAt })
      .where(
        and(eq(extensionStartIntents.spaceId, this.spaceId), eq(extensionStartIntents.runId, runId))
      )
      .run();
    if (written.changes !== 1) throw new Error('The extension Stop request changed.');
  }

  /** Apply a matched destination result inside the source's run decision. */
  acknowledge(start: Start, outcome: Outcome): State | 'conflict' {
    if (!this.db.$client.inTransaction)
      throw new Error('Acknowledgement requires a run transaction.');
    if (!isOutcome(outcome)) return 'conflict';
    return this.change(start, (state) => {
      if (state === outcome || state === 'retiring') return outcome;
      return state === 'offered' && outcome === 'consumed' ? outcome : 'conflict';
    });
  }

  private change(
    start: Start,
    next: (state: State, reason: string | null) => State | 'conflict',
    retirement?: Pick<Intent, 'retirementReason' | 'retirementBy'>
  ): State | 'conflict' {
    return this.db.transaction(
      () => {
        const current = this.get(start.runId);
        if (!current || !sameStart(current, start)) return 'conflict';
        const state = next(current.state, current.retirementReason);
        if (state !== 'conflict' && state !== current.state) {
          const written = this.db
            .update(extensionStartIntents)
            .set({ state, ...retirement })
            .where(eq(extensionStartIntents.runId, current.runId))
            .run();
          if (written.changes !== 1) throw new Error('Extension start decision was not saved.');
          // Schedule a read after commit. The start effect itself may already be gone.
          if (state === 'retiring') this.record.effects.announceWork();
        }
        return state;
      },
      { behavior: 'immediate' }
    );
  }
}

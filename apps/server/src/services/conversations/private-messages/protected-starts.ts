/**
 * A protected source's start through the turn port (spec
 * `turns-survive-restarts` §4.7, "A protected source's start through the
 * port", T11b, DOR-5500): a connection's event, a decided connection request,
 * a room hand-off's ending and a page's events.
 *
 * - **One source, one turn.** `accept` saves the run, holding no words, and its
 *   `start_turn` through {@link ProtectedRunPort.startProtected}, inside its own
 *   transaction. The receipt's `queue_message_id` holds the run's id.
 * - **The claim at hand-over.** After admission's `go` the source prepares the
 *   words and makes the claim (`build`), and answers the turn with the claim's
 *   words and carry. Nothing keeps the words but the hand-over request.
 * - **A page's not-before.** Before any claim, a page whose turn budget named a
 *   later time, or whose delivery is not running, waits `source_deferred`; so
 *   does a claim the budget defers. Such a wait counts no attempts.
 * - **Three answers after the claim.** A wait gives the claim back
 *   (`giveBack`); a final refusal cancels the receipt with the run
 *   (`endedWithoutTurn`); no answer leaves the receipt `outcome_unknown`.
 * - **Endings.** `started` moves the receipt to `turn_started`; an ending after
 *   it settles the receipt in the transaction that writes the ending.
 *
 * Every hook finds the receipt by the run's id (`queue_message_id`), so a run
 * an earlier version wrote for a queue row is never read as this source's.
 *
 * Turn code: the port is handed in by startup, never imported, and the run
 * record imports nothing from here.
 *
 * @module services/conversations/private-messages/protected-starts
 */
import type { SessionMessageAcceptanceReceipt } from '@dorkos/db';
import type { StartTurnInput } from '@dorkos/shared/turn-port';
import type { ProtectedHandoffCarry } from '@dorkos/shared/turn-start-carries';
import { logger } from '../../../lib/logger.js';
import type { PrivateSessionMessageAcceptanceService } from './acceptance.js';
import { PrivateSessionMessageRefusalError } from './refusal.js';
import { privateSourceOrigin, privateSourceRefOf } from './private-runs.js';

/** The source kind a protected receipt's run names: `private-receipt:<receiptId>`. */
export const PROTECTED_RECEIPT_SOURCE = 'private-receipt';

/** The source kind a page's run names: `doc-batch:<batchId>`. */
export const PAGE_BATCH_SOURCE = 'doc-batch';

/** Kept in a run's `ending_detail` when nobody can know whether its turn ran (§7.3). */
const OUTCOME_UNKNOWN = 'outcome_unknown';

/**
 * The endings a receipt settles `ok` for, as the dispatcher settled them before
 * T11b (`launch/turn-not-started.ts`): a stop and a usage limit are no failure
 * of the source's work. A refusal or a failure settles `failed`.
 */
const SETTLES_OK = new Set(['completed', 'stopped', 'limited']);

/** How long a source that cannot be reached waits before it is tried again. */
const SOURCE_UNREACHABLE_RETRY_MS = 30_000;

/**
 * How long a page's run waits for its delivery to run before it ends (the
 * pump's own bound for work it never admitted): it never waits forever.
 *
 * @internal Exported for testing.
 */
export const PAGE_HOST_EXPIRY_MS = 24 * 60 * 60_000;

/**
 * Why a page's run ended when its delivery never ran within {@link PAGE_HOST_EXPIRY_MS}.
 *
 * @internal Exported for testing.
 */
export const PAGE_HOST_EXPIRED = 'document_delivery_not_running';

/** A run, as this source reads it. */
interface ProtectedRun {
  id: string;
  sessionId: string;
  status: string;
  ending: string | null;
  endingDetail: { cancelledBecause?: string; outcomeUnknown?: true };
  /** The runtime's own reference for the turn, recorded with `started`. */
  runtimeTurnRef: number | null;
}

/** What a protected source's `build` answers (the run record's `BuiltTurn`). */
type ProtectedBuild =
  | { kind: 'turn'; input: StartTurnInput }
  | { kind: 'nothing'; why: string }
  | { kind: 'busy'; retryAt: number; wait?: 'source_deferred' };

/** The hooks the run record calls on this source. */
export interface ProtectedWordSource {
  readonly protected: true;
  read(id: string, run: { sessionId: string }): string | undefined;
  build(id: string, run: ProtectedRun): Promise<ProtectedBuild>;
  claimed(id: string, run: ProtectedRun): boolean;
  giveBack(id: string, run: ProtectedRun): void;
  backInLine(id: string, run: ProtectedRun, cause: string | undefined): void;
  started(id: string, run: ProtectedRun): void;
  endedAfterStart(id: string, run: ProtectedRun): void;
  endedWithoutTurn(id: string, run: ProtectedRun): void;
}

/** The turn port's space face, as a protected source reads it. */
export interface ProtectedRunPort {
  /** Save a protected run and its `start_turn` inside the caller's transaction. */
  startProtected(input: StartTurnInput): { runId: string };
  /** Read a protected run's words back through its source. */
  registerSource(kind: string, source: ProtectedWordSource): () => void;
  /** Cancel a run that has not started (5 or 9), with what ended it. */
  cancelRun(runId: string, why: string): void;
  /** Mark a run a gone boot's death ended after `started`; false for any other run. */
  outcomeUnknownAfterDeadBoot(runId: string): boolean;
}

/** What starts a protected run beside its words: everything but the claim's. */
type ProtectedStartFields = Omit<StartTurnInput, 'content'>;

/**
 * The start a protected receipt's run is saved with, and handed over with
 * (`content` added at the claim). The start names the receipt's chat; a room
 * hand-off's ending and a page's events name its runtime too, which the
 * computer face checks (`runtime_mismatch`). A connection's event and a page's
 * events carry the outsider mark: an outside service's event, or a page's
 * reader, starts the turn (DOR-3650).
 *
 * @param receipt - The receipt, or the draft being accepted with its id.
 */
export function protectedStartOf(
  receipt: Pick<
    SessionMessageAcceptanceReceipt,
    'id' | 'sourceKind' | 'sourceId' | 'sessionId' | 'originRuntime' | 'originAgentPath'
  >
): ProtectedStartFields {
  return {
    sessionId: receipt.sessionId,
    origin: privateSourceOrigin(receipt.sourceKind),
    tier: 'owner',
    sourceRef: privateSourceRefOf({
      sourceKind: receipt.sourceKind,
      sourceId: receipt.sourceId,
      receiptId: receipt.id,
    }),
    protectedWords: true,
    unattended: true,
    ...(receipt.originAgentPath ? { cwd: receipt.originAgentPath } : {}),
    ...(BOUND_KINDS.has(receipt.sourceKind) ? { runtime: receipt.originRuntime } : {}),
    ...(OUTSIDER_KINDS.has(receipt.sourceKind)
      ? { carriedMarks: { outsider: true as const } }
      : {}),
  };
}

/** The kinds whose start names the runtime its source was accepted for. */
const BOUND_KINDS: ReadonlySet<string> = new Set(['room_handoff_terminal', 'document_event_batch']);
/** The kinds whose turn carries the outsider mark. */
const OUTSIDER_KINDS: ReadonlySet<string> = new Set(['connector_event', 'document_event_batch']);

/** The placeholder a wordless protected run is saved with: never sent, never shown. */
const NO_WORDS = '[protected source]';

/**
 * Save a protected receipt's run, holding no words, and its `start_turn`,
 * inside the acceptance's transaction.
 *
 * @param port - The space face.
 * @param receipt - The receipt being accepted.
 * @returns The run's id, which the receipt keeps as its `queue_message_id`.
 */
export function saveProtectedRun(
  port: Pick<ProtectedRunPort, 'startProtected'>,
  receipt: Parameters<typeof protectedStartOf>[0]
): string {
  return port.startProtected({ ...protectedStartOf(receipt), content: NO_WORDS }).runId;
}

/** A claim refusal code, when the throw is one. */
function codeOf(err: unknown): string | undefined {
  return err instanceof PrivateSessionMessageRefusalError ? err.code : undefined;
}

/** Claim refusals after which the receipt is cancelled with the code (§4.7). */
const FINAL_CLAIM_CODES = new Set([
  'prepared_source_mismatch',
  'dispatch_binding_changed',
  'invalid_source_decision',
  'invalid_source_deferral',
]);

/** Claim refusals that mean the receipt was no longer `accepted` (property 2 says never). */
const LOST_CLAIM_CODES = new Set(['dispatch_already_claimed', 'dispatch_claim_raced']);

/**
 * Build the word source for protected receipts.
 *
 * @param service - The acceptance service.
 * @param port - The space face, for the writes a source makes on a run.
 * @param now - The clock, epoch ms.
 * @param pageHostRunning - Whether a page's delivery runs, so its run may start.
 *   Absent, it always does.
 */
export function protectedReceiptSource(
  service: PrivateSessionMessageAcceptanceService,
  port: Pick<ProtectedRunPort, 'cancelRun' | 'outcomeUnknownAfterDeadBoot'>,
  now: () => number = Date.now,
  pageHostRunning: () => boolean = () => true
): ProtectedWordSource {
  const receiptOf = (run: ProtectedRun): SessionMessageAcceptanceReceipt | undefined =>
    service.findByQueueMessageId(run.id);
  // The receipt goes `turn_started` with the run's own turn reference (the record keeps it;
  // the receipt keeps none). A source that cannot place the turn by it (a page, with no
  // reference) refuses: nobody can say which turn read it, so the receipt is in doubt.
  const markStarted = (receipt: SessionMessageAcceptanceReceipt, run: ProtectedRun): void => {
    try {
      service.markTurnStarted(receipt.id, run.runtimeTurnRef ?? 0);
    } catch (err) {
      const code = codeOf(err);
      if (code === undefined) throw err;
      service.markOutcomeUnknown(receipt.id, code);
    }
  };
  const busy = (): Extract<ProtectedBuild, { kind: 'busy' }> => ({
    kind: 'busy',
    retryAt: now() + SOURCE_UNREACHABLE_RETRY_MS,
  });
  // A page's time to wait before any claim (§4.7, "Admission answered go"): its delivery not
  // running yet (woken when it starts; the named time is only a backstop, and past the
  // expiry the run ends), or a turn budget that named a later time.
  const pageNotBefore = (receipt: SessionMessageAcceptanceReceipt): ProtectedBuild | undefined => {
    if (receipt.sourceKind !== 'document_event_batch') return undefined;
    if (!pageHostRunning()) {
      if (now() - Date.parse(receipt.acceptedAt) >= PAGE_HOST_EXPIRY_MS) {
        return { kind: 'nothing', why: PAGE_HOST_EXPIRED };
      }
      return { ...busy(), wait: 'source_deferred' };
    }
    const at = service.dispatchNotBefore(receipt.id);
    return at === undefined ? undefined : deferredTo(at);
  };
  const deferredTo = (at: string): ProtectedBuild => {
    const time = Date.parse(at);
    return {
      kind: 'busy',
      retryAt: Number.isFinite(time) ? time : now() + SOURCE_UNREACHABLE_RETRY_MS,
      wait: 'source_deferred',
    };
  };
  return {
    protected: true,
    // The words are never kept: only the claim reads them, at hand-over.
    read: () => undefined,

    async build(_id, run) {
      const receipt = receiptOf(run);
      if (!receipt) return { kind: 'nothing', why: 'start_lost' };
      if (receipt.state !== 'accepted') {
        logger.error('[private messages] a protected run was let go with its receipt claimed', {
          runId: run.id,
          state: receipt.state,
        });
        return { kind: 'nothing', why: OUTCOME_UNKNOWN };
      }
      let prepared;
      try {
        const notBefore = pageNotBefore(receipt);
        if (notBefore !== undefined) return notBefore;
        prepared = await service.prepare(receipt.id);
      } catch (err) {
        if (service.isPreclaimRefusal(receipt.id, err)) {
          return { kind: 'nothing', why: codeOf(err) ?? 'authority_changed_before_dispatch' };
        }
        // The source's store cannot be reached: try again at the time it names.
        return busy();
      }
      let claimed;
      try {
        // The door holds the binding now (`runtime_mismatch`); the claim checks the receipt's own.
        claimed = service.claim(receipt.id, prepared, {
          sessionId: receipt.sessionId,
          runtime: receipt.originRuntime,
        });
      } catch (err) {
        const code = codeOf(err);
        if (code !== undefined && FINAL_CLAIM_CODES.has(code))
          return { kind: 'nothing', why: code };
        if (code !== undefined && LOST_CLAIM_CODES.has(code)) {
          return { kind: 'nothing', why: OUTCOME_UNKNOWN };
        }
        if (service.isPreclaimRefusal(receipt.id, err)) {
          return { kind: 'nothing', why: code ?? 'authority_changed_before_dispatch' };
        }
        return busy();
      }
      if (claimed.deferred === true) return deferredTo(claimed.nextEligibleAt);
      const carry = claimed.roomHandoffCarry as ProtectedHandoffCarry | undefined;
      return {
        kind: 'turn',
        input: {
          ...protectedStartOf(receipt),
          content: claimed.content,
          ...(carry ? { handoffCarry: carry } : {}),
          ...(claimed.docEvents ? { docEvents: claimed.docEvents } : {}),
        },
      };
    },

    claimed: (_id, run) => {
      const state = receiptOf(run)?.state;
      return state !== undefined && state !== 'accepted';
    },

    giveBack: (_id, run) => {
      const receipt = receiptOf(run);
      if (receipt?.state === 'dispatching') service.giveBackClaim(receipt.id);
    },

    backInLine(_id, run, cause) {
      const receipt = receiptOf(run);
      // Nothing claimed: it waits again like any run.
      if (!receipt || receipt.state === 'accepted') return;
      // Only the computer's own word before the line gives a claim back.
      if (
        receipt.state === 'dispatching' &&
        (cause === 'hand_back' || cause === 'runtime_opened')
      ) {
        service.giveBackClaim(receipt.id);
        return;
      }
      // Its owner is gone, its lease ran out, recovery put it back, or a boot pass already
      // ended its receipt: never in line again.
      const why = receipt.state === 'cancelled' ? receipt.cancellationCode : null;
      port.cancelRun(run.id, why ?? OUTCOME_UNKNOWN);
    },

    started: (_id, run) => {
      const receipt = receiptOf(run);
      if (receipt?.state === 'dispatching') markStarted(receipt, run);
    },

    endedAfterStart: (_id, run) => {
      const receipt = receiptOf(run);
      if (!receipt) return;
      // A turn a gone boot's death cut: nobody knows how far it got, so it is
      // never settled and never carried on (property 6, §7.3). The boot pass
      // (`recoverUnobservedAttempts`) marks its receipt `outcome_unknown`.
      if (port.outcomeUnknownAfterDeadBoot(run.id)) return;
      // A start the record saw before its turn ended, in one write with its ending.
      if (receipt.state === 'dispatching') markStarted(receipt, run);
      service.settle(receipt.id, SETTLES_OK.has(run.ending ?? '') ? 'ok' : 'failed');
    },

    endedWithoutTurn: (_id, run) => {
      const receipt = receiptOf(run);
      if (!receipt) return;
      const why = run.endingDetail.cancelledBecause ?? run.ending ?? 'cancelled';
      if (why === OUTCOME_UNKNOWN || run.endingDetail.outcomeUnknown === true) {
        service.markOutcomeUnknown(receipt.id, 'runtime_effect_not_observed');
        return;
      }
      // A claim the run never used is given back first, so the cancel below reaches it.
      if (receipt.state === 'dispatching') service.giveBackClaim(receipt.id);
      service.cancel(receipt.id, why === 'runtime_mismatch' ? 'dispatch_binding_changed' : why);
    },
  };
}

/**
 * The run a receipt being accepted is saved with, through the turn port's
 * save, or none: a host with no save wired (a bare test host) keeps the queue
 * row.
 *
 * @param save - The acceptance service's bound save, when startup set it.
 * @param draft - The receipt being accepted.
 * @param receiptId - Its id.
 * @returns The run's id, or `undefined` for the queue path.
 */
export function protectedRunOf(
  save: ((receipt: Parameters<typeof saveProtectedRun>[1]) => string) | undefined,
  draft: Omit<Parameters<typeof saveProtectedRun>[1], 'id'>,
  receiptId: string
): string | undefined {
  return save?.({ ...draft, id: receiptId });
}

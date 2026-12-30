/**
 * What an agent hears when DorkOS's servers ran its action but the answer was lost.
 *
 * A read changes nothing, so it simply failed and may be tried again. A write is
 * never sent twice: the hosted receipt is asked for instead, which says whether the
 * action ran and never runs it. Only when no receipt comes is the outcome unknown.
 *
 * @module services/connectors/providers/managed/managed-execution-outcome
 */
import type {
  ManagedConnectorExecutionReceipt,
  ManagedConnectorExecutionReceiptStatus,
} from '@dorkos/shared/connector-managed-schemas';
import {
  isPaidOperation,
  type ConnectorOperationRevision,
  type ConnectorProviderExecuteResult,
} from '@dorkos/shared/connector-schemas';

/** How long a receipt is asked for in all, for an action that outlived its own time limit. */
const RECEIPT_WAIT_MS = 15_000;
/** The pause between two asks while the action still runs. */
const RECEIPT_ASK_EVERY_MS = 1_000;

/** The ids one attempt was sent under; a receipt must carry the same ones. */
export interface ManagedAttemptIds {
  readonly attemptId: string;
  readonly logicalOperationId: string;
  readonly attemptIndex: number;
}

/**
 * Whether an action may simply be run again: it only reads, and running it costs nothing.
 *
 * @param operation - The action's frozen revision
 */
export function isRepeatableRead(operation: ConnectorOperationRevision): boolean {
  return operation.capabilityClassification === 'read' && !isPaidOperation(operation);
}

/** What an agent hears about a read that costs money, when nobody can say it didn't run. */
const PAID_READ_MAY_HAVE_RUN =
  'This may have run, but no answer came back. Running it again may cost money, so ask the person first.';

/** A read whose answer was lost: nothing changed, so it may be tried again. */
export function readFailed(): ConnectorProviderExecuteResult {
  return {
    status: 'error',
    code: 'MANAGED_READ_FAILED',
    message:
      'The answer to this read didn’t come back from DorkOS’s servers. Reading changes nothing, so you can try again.',
    retryable: true,
  };
}

/** A read the servers turned down: trying again would be turned down too. */
export function readRefused(): ConnectorProviderExecuteResult {
  return {
    status: 'error',
    code: 'MANAGED_READ_REFUSED',
    message:
      'DorkOS’s servers turned this read down, so nothing was read. Tell the person if it keeps happening.',
    retryable: false,
  };
}

/**
 * An action nobody can say ran or not.
 *
 * @param code - Why nobody can
 * @param message - What the agent reads
 */
export function outcomeUnknown(code: string, message: string): ConnectorProviderExecuteResult {
  return { status: 'outcome_unknown', code, message };
}

/**
 * What an outcome means for a read; a write's is left as it is.
 *
 * A free read is never left unknown: it may simply be run again. One that costs
 * money never invites a second run. The hosted service calls any unanswered read
 * safe to try again, and an unknown outcome says to look in the app, which shows
 * nothing for a read.
 *
 * @param operation - The action's frozen revision
 * @param result - What became of an attempt that was sent, and not held for approval
 */
export function settleRead(
  operation: ConnectorOperationRevision,
  result: ConnectorProviderExecuteResult
): ConnectorProviderExecuteResult {
  if (operation.capabilityClassification !== 'read') return result;
  const unknown = result.status === 'outcome_unknown';
  if (!isPaidOperation(operation)) return unknown ? readFailed() : result;
  if (unknown) return { ...result, message: PAID_READ_MAY_HAVE_RUN };
  if (result.status !== 'error' || !result.retryable) return result;
  return { ...result, message: PAID_READ_MAY_HAVE_RUN, retryable: false };
}

/** An outcome that is known although the action's answer is gone. */
function answerLost(message: string): ConnectorProviderExecuteResult {
  return { status: 'error', code: 'RESULT_NOT_RETAINED', message, retryable: false };
}

/**
 * Whether a receipt is this attempt's own.
 *
 * @param receipt - The hosted receipt
 * @param attempt - The ids the attempt was sent under
 */
export function isReceiptOf(
  receipt: ManagedConnectorExecutionReceipt,
  attempt: ManagedAttemptIds
): boolean {
  return (
    receipt.attemptId === attempt.attemptId &&
    receipt.logicalOperationId === attempt.logicalOperationId &&
    receipt.attemptIndex === attempt.attemptIndex
  );
}

/**
 * What a receipt says about an attempt whose answer is gone.
 *
 * A write that ran is a success, so the usage record and the note to the person
 * say it ran. A paid read that ran is not: the agent never got what it asked for.
 *
 * @param receipt - The hosted receipt
 * @param attempt - The ids the attempt was sent under
 * @param operation - The action's frozen revision
 */
export function resultOfReceipt(
  receipt: ManagedConnectorExecutionReceipt,
  attempt: ManagedAttemptIds,
  operation: ConnectorOperationRevision
): ConnectorProviderExecuteResult {
  if (!isReceiptOf(receipt, attempt)) {
    return outcomeUnknown(
      'MANAGED_RECEIPT_IDENTITY_MISMATCH',
      'The hosted service returned receipt evidence for another attempt.'
    );
  }
  switch (receipt.outcome) {
    case 'success':
      if (isRepeatableRead(operation)) return readFailed();
      return operation.capabilityClassification === 'read'
        ? answerLost(
            'This ran, but its answer was lost. Running it again may cost money, so ask the person first.'
          )
        : {
            status: 'success',
            data: {
              note: 'This action ran, but the app’s answer was lost. Don’t run it again. Look in the app if you need the details.',
            },
          };
    case 'error':
      return answerLost(
        operation.capabilityClassification === 'read'
          ? PAID_READ_MAY_HAVE_RUN
          : 'This action failed, and the details were lost. Check the app before trying again.'
      );
    case 'cancelled':
    case 'unsupported':
      return answerLost('This action didn’t run.');
    case 'outcome_unknown':
      return outcomeUnknown(
        'MANAGED_RESULT_UNAVAILABLE',
        'The hosted service has not confirmed a result for this attempt.'
      );
  }
}

/** Wait, or stop waiting when the signal ends. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });
}

/**
 * Ask for an attempt's receipt until there is one, for {@link RECEIPT_WAIT_MS} in
 * all. Asking never runs the action.
 *
 * @param opts.ask - Reads the receipt of the attempt
 * @param opts.isRefusal - Whether an error is a plain no, which asking again won't change
 * @param opts.signal - Ends the wait early when the caller is gone
 * @returns The receipt, or `undefined` when none came
 */
export async function awaitReceipt(opts: {
  ask: (signal: AbortSignal) => Promise<ManagedConnectorExecutionReceiptStatus>;
  isRefusal: (error: unknown) => boolean;
  signal: AbortSignal;
}): Promise<ManagedConnectorExecutionReceipt | undefined> {
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), RECEIPT_WAIT_MS);
  const signal = AbortSignal.any([opts.signal, limit.signal]);
  try {
    while (!signal.aborted) {
      try {
        const status = await opts.ask(signal);
        if (status.state === 'recorded') return status.receipt;
        // Held for the owner's approval: nothing ran, and nothing will while this waits.
        if (status.state === 'held') return undefined;
      } catch (error) {
        if (opts.isRefusal(error)) return undefined;
      }
      await pause(RECEIPT_ASK_EVERY_MS, signal);
    }
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

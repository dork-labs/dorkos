/** Check the exact DorkOS worker, never a supervisor, reviewer or chat with a similar path. */
import path from 'node:path';
import { realpath } from 'node:fs/promises';
import { readPackageFileWithin } from '@dorkos/shared/bounded-read';
import type { FlowRunRecord } from '../../../session/fleet/flow-run-link.js';
import { encodeWorker, type WorkerContext, type NativeCall } from './protocol.js';

/** Captured by the owning process at the start of the exact native turn. */
export interface ActiveWorker {
  readonly worker: WorkerContext;
  readonly revision: number;
  readonly mainCheckout: string;
  readonly model: string;
  readonly origin: string;
  readonly acceptedMessageId: string;
  readonly signal: AbortSignal;
  /** Revalidate process, profile, call, native session and turn identity synchronously. */
  owns(call: NativeCall): boolean;
}

/** Composition uses the uncached project-root resolver and the shared Flow file parser. */
export interface RunReader {
  checkout(cwd: string, signal: AbortSignal): Promise<string | null>;
  parse(text: string): Record<string, FlowRunRecord> | null;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Read the actual store on each check, including the check after evaluation. */
export async function stillBound(
  binding: ActiveWorker,
  reader: RunReader,
  signal: AbortSignal
): Promise<boolean> {
  const { worker, mainCheckout, revision } = binding;
  const cancel = AbortSignal.any([signal, binding.signal]);
  const lookup = async () => {
    cancel.throwIfAborted();
    let abort!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => reject(new Error('Lookup cancelled.'));
      cancel.addEventListener('abort', abort, { once: true });
    });
    try {
      return await Promise.race([reader.checkout(worker.cwd, cancel), cancelled]);
    } finally {
      cancel.removeEventListener('abort', abort);
    }
  };
  const stopped = () => signal.aborted || binding.signal.aborted;
  if (
    stopped() ||
    !encodeWorker(worker) ||
    !path.isAbsolute(mainCheckout) ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    !binding.origin ||
    !binding.model ||
    !binding.acceptedMessageId
  )
    return false;
  try {
    if ((await realpath(worker.cwd)) !== worker.cwd || stopped()) return false;
    if ((await lookup()) !== mainCheckout || stopped()) return false;
    if ((await realpath(mainCheckout)) !== mainCheckout || stopped()) return false;
    const text = await readPackageFileWithin(
      mainCheckout,
      '.dork/flow/flow-state.json',
      1024 * 1024,
      'Flow state'
    );
    if (stopped()) return false;
    const state = reader.parse(text);
    if (!state || !Object.hasOwn(state, worker.issueId)) return false;
    const matches = Object.values(state).filter((run) => {
      const drain = record(run.drain);
      return [
        run.sessionId,
        record(drain?.worker)?.sessionId,
        record(drain?.reviewer)?.sessionId,
      ].includes(worker.expectedSessionId);
    });
    const run = matches[0];
    if (
      matches.length !== 1 ||
      !run ||
      run !== state[worker.issueId] ||
      run.issueId !== worker.issueId ||
      run.sessionId !== worker.expectedSessionId ||
      run.status !== 'running' ||
      run.host !== 'dorkos' ||
      run.runtime !== worker.runtime ||
      run.account !== worker.accountId ||
      run.worktreePath !== worker.cwd
    )
      return false;
    const drain = record(run.drain);
    const slot = record(drain?.worker);
    return (
      drain?.v === 1 &&
      drain.rev === revision &&
      typeof drain.phase === 'string' &&
      ['working', 'fixing', 'fixing-ci'].includes(drain.phase) &&
      !run.completedAt &&
      record(run.limit)?.state !== 'handing-off' &&
      slot?.host === 'dorkos' &&
      slot.runtime === worker.runtime &&
      slot.sessionId === worker.expectedSessionId &&
      slot.cwd === worker.cwd &&
      slot.account === worker.accountId &&
      slot.model === binding.model &&
      slot.launchPath === 'prepared' &&
      slot.dorkosUrl === binding.origin &&
      slot.acceptedMessageId === binding.acceptedMessageId &&
      (slot.pending === undefined || slot.pending === false) &&
      record(drain.reviewer)?.sessionId !== worker.expectedSessionId &&
      !stopped()
    );
  } catch {
    return false;
  }
}

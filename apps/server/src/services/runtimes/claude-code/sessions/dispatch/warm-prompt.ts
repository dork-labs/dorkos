import { requestWithinBound } from '../bounded-control.js';
import { deliverySignal, INIT_TIMEOUT_MS, type PumpDispatch } from '../session-pump-contract.js';

/**
 * Propagate a rejected check to dispatch, never into the SDK's input reader.
 * The first frame rides the launch and may be consumed before init. A slot
 * wait belongs to launch, so bound the handoff only once the process is ready.
 */
export async function sendCheckedWarmPrompt(
  message: PumpDispatch,
  beforeSend: () => boolean | void,
  deliver: (message: PumpDispatch) => void | Promise<void>,
  consumed: () => Promise<void> | undefined,
  refuseLaunch: (error: unknown) => void
): Promise<void> {
  let open = true;
  const handed = deliverySignal();
  function check() {
    if (!open) return false;
    try {
      if (beforeSend() === false) throw new Error('Claude input was refused.');
      handed.resolve();
    } catch (error) {
      handed.reject(error);
      refuseLaunch(error);
      return false;
    }
  }
  try {
    const launched = deliver({ ...message, beforeSend: check });
    if (launched) await launched;
    const ended = consumed();
    await requestWithinBound(
      () =>
        ended
          ? Promise.race([
              handed.promise,
              ended.then(() => {
                throw new Error('Claude stopped before taking this input.');
              }),
            ])
          : handed.promise,
      INIT_TIMEOUT_MS,
      'Claude input handoff'
    );
  } finally {
    // A timed-out frame may still be queued. Its eventual read must send nothing.
    open = false;
  }
}

import { requestWithinBound } from '../bounded-control.js';
import { INIT_TIMEOUT_MS, type PumpDispatch } from '../session-pump-contract.js';

/**
 * Wait for an opt-in prompt's send-time check without stopping the existing query.
 * On refusal, drop only its frame. The SDK can keep reading the warm stream.
 */
export async function sendCheckedWarmPrompt(
  message: PumpDispatch,
  beforeSend: () => boolean | void,
  push: (message: PumpDispatch) => void,
  ended: Promise<void> | undefined
): Promise<void> {
  let open = true;
  try {
    await requestWithinBound(
      () => {
        const handed = new Promise<void>((resolve, reject) => {
          push({
            ...message,
            beforeSend: () => {
              if (!open) return false;
              try {
                const allowed = beforeSend();
                resolve();
                return allowed;
              } catch (error) {
                reject(error);
                return false;
              }
            },
          });
        });
        return ended
          ? Promise.race([
              handed,
              ended.then(() => {
                throw new Error('Claude stopped before taking this input.');
              }),
            ])
          : handed;
      },
      INIT_TIMEOUT_MS,
      'Claude input handoff'
    );
  } finally {
    // A timed-out frame may still be queued. Its eventual read must send nothing.
    open = false;
  }
}

/**
 * The claim on an idempotency key while a send with it is being accepted
 * (spec `send-to-an-agent` §4.6, P36). One call holds `send:<caller key>:<key>`
 * at a time. A second call with the same key waits up to five seconds for the
 * first to commit or roll back, then reads what the first left; if the first
 * is still being accepted, it answers `idempotency_key_in_flight`.
 *
 * In memory: the claim covers one process's acceptance. Beneath it, the run's
 * unique `start_key` is what keeps two runs from one key across anything else.
 *
 * @module services/runs/sends/send-claims
 */
import { sendRefusal } from './send-refusals.js';

/** How long a second call with a key waits for the first. */
const CLAIM_WAIT_MS = 5_000;

/** The `retryAfterMs` an in-flight key answers with. */
const IN_FLIGHT_RETRY_MS = 1_000;

/** The claims held now. See the module doc. */
export class SendClaims {
  private readonly held = new Map<string, Promise<void>>();

  /**
   * Run `accept` holding the claim on `key`, after any call that holds it now.
   *
   * @param key - The run's start key, `send:<caller key>:<idempotency key>`.
   * @param accept - The acceptance: it reads what an earlier call saved, then saves or answers.
   * @param waitMs - How long to wait for a call that holds it; {@link CLAIM_WAIT_MS}.
   * @throws {CapabilityToolError} `SEND_KEY_IN_FLIGHT` when the holder is still accepting.
   */
  async hold<T>(key: string, accept: () => Promise<T>, waitMs = CLAIM_WAIT_MS): Promise<T> {
    const deadline = Date.now() + waitMs;
    // Several calls may wait on one holder: each that wakes to find another
    // already holding the key waits again, inside the same five seconds.
    for (let ahead = this.held.get(key); ahead; ahead = this.held.get(key)) {
      const left = deadline - Date.now();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<'late'>((resolve) => {
        timer = setTimeout(() => resolve('late'), Math.max(0, left));
      });
      const settled = await Promise.race([ahead.then(() => 'done' as const), late]);
      clearTimeout(timer);
      if (settled === 'late') {
        throw sendRefusal('SEND_KEY_IN_FLIGHT', undefined, IN_FLIGHT_RETRY_MS);
      }
    }
    let release!: () => void;
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.held.set(key, mine);
    try {
      return await accept();
    } finally {
      this.held.delete(key);
      release();
    }
  }
}

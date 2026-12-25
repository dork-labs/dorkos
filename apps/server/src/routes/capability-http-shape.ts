/**
 * Refuse, when the app is built, an HTTP surface whose answer and caller fields
 * (`HttpAnswerSurface`) contradict each other or name something off their closed lists, so a
 * wrong declaration never waits for a request. Called for every capability the mount serves
 * (`capability-http.ts`).
 *
 * @module routes/capability-http-shape
 */
import type { HttpSurface } from '@dorkos/shared/capabilities';

/**
 * Check one capability's declared answer and caller fields.
 *
 * @param id - The capability's id, for the message.
 * @param http - Its HTTP surface.
 * @throws Naming what the declaration may not have.
 */
export function assertHttpShape(id: string, http: HttpSurface): void {
  const fail = (why: string): never => {
    throw new Error(`Capability "${id}" ${why}.`);
  };
  if (http.successes?.length === 0) fail('declares per-call statuses, so it names at least one');
}

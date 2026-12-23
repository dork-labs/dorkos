/**
 * The Transport slice for a chat's watches (spec `one-wake-and-watchers` §8.2):
 * a person stopping one from the line above the composer. What the chat waits
 * on arrives on its stream (`wakes_update`); nothing here reads it.
 *
 * @module shared/transport-wakes
 */
import type { WakeRegistrationView } from './wake-schemas.js';

/** A person's action on a chat's watches. */
export interface WakesTransport {
  /**
   * Stop waiting on a watch. The chat is told once. One that already ended is
   * answered as it is.
   *
   * @param registrationId - The watch.
   * @returns The watch after the change.
   */
  stopWaiting(registrationId: string): Promise<WakeRegistrationView>;
}

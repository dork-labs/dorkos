/**
 * Sealing server state a hold binds (`ConfirmFirstSheet.heldState`, `StepUpStatement.heldState`,
 * DOR-4978): an HMAC under a per-process random key. Its own module, with no
 * capability imports, so the capability port can re-export it.
 *
 * @module services/core/capabilities/declarations/held-state
 */
import { createHmac, randomBytes } from 'node:crypto';

/** This process's key: held actions die with the process anyway. */
const HELD_STATE_KEY = randomBytes(32);

/**
 * Seal server state for a confirm-first hold, so the value bound into a hold
 * says nothing about the state it was read from, and only this process can
 * make one that matches.
 *
 * @param state - The state as read (a stored record's fingerprint).
 * @returns The keyed hash, base64url.
 */
export function sealHeldState(state: string): string {
  return createHmac('sha256', HELD_STATE_KEY).update(state).digest('base64url');
}

/**
 * Thrown by a `tryFirst` handler when its write refused for want of the person's confirm
 * (`try-first.ts`). It carries nothing: the registry builds the hold from the capability's own
 * declaration. Kept here, with no imports, so the capability port re-exports it without
 * reaching one more file.
 */
export class HoldForConfirmation extends Error {
  constructor() {
    super('This change waits for the person to confirm it.');
    this.name = 'HoldForConfirmation';
  }
}

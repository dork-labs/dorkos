/**
 * What a `tryFirst` handler throws when its write refused for want of the person's confirm
 * (`try-first.ts`). Its own leaf module, with no imports, so the capability port can re-export it.
 *
 * @module services/core/capabilities/declarations/hold-for-confirmation
 */

/**
 * Thrown by a `tryFirst` handler when its write refused for want of the person's confirm. It
 * carries nothing: the registry builds the hold from the capability's own declaration.
 */
export class HoldForConfirmation extends Error {
  constructor() {
    super('This change waits for the person to confirm it.');
    this.name = 'HoldForConfirmation';
  }
}

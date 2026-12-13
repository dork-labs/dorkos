/**
 * Hand mini apps the run record's wake store (spec `one-wake-and-watchers`
 * §7): the one place the extensions domain's wake port is set. The store lives
 * on the space side, so the port is built here, at boot, where both sides may
 * be imported.
 *
 * @module startup/steps/capability-wiring/extension-wakes
 */
import type { WakeStore } from '../../../services/runs/wakes/wake-store.js';
import type { RunStore } from '../../../services/runs/run-store.js';
import { chatKeyOf } from '../../../services/session/turn-port/index.js';
import {
  extensionWakes,
  type ExtensionWakesPort,
  type WakesPortSlot,
} from '../../../services/extensions/wakes/wake-port.js';

/**
 * The port over one wake store and run record.
 *
 * @param wakes - The run record's wake store.
 * @param runs - The run record's store, used only to read a chat's live run.
 */
export function wakesPortOver(
  wakes: WakeStore,
  runs: Pick<RunStore, 'liveRunOf'>
): ExtensionWakesPort {
  return {
    // The chat by the key its runs and queue rows use (§7.1).
    register: (input) => wakes.create({ ...input, sessionId: chatKeyOf(input.sessionId) }),
    fire: (input) => wakes.fire(input),
    cancel: (registrationId, extensionId) =>
      wakes.end(registrationId, 'cancelled', 'app', extensionId),
    get: (registrationId, extensionId) => wakes.get(registrationId, extensionId),
    list: (filter, limit) => wakes.list(filter, limit),
    endForRemovedApp: (extensionId) => {
      const active = wakes.list({ extensionId, states: ['active'] });
      for (const registration of active) {
        wakes.end(registration.id, 'ended', 'app_removed', extensionId);
      }
      return active.length;
    },
    liveRunOf: (sessionId) => runs.liveRunOf(sessionId)?.id,
  };
}

/**
 * Set the server's wake port, once, from the installed run record.
 *
 * @param record - The run record's wake store and run store.
 * @param slot - The slot to fill; the server's own by default.
 */
export function wireExtensionWakes(
  record: { wakes: WakeStore; store: Pick<RunStore, 'liveRunOf'> },
  slot: WakesPortSlot = extensionWakes
): void {
  slot.set(wakesPortOver(record.wakes, record.store));
}

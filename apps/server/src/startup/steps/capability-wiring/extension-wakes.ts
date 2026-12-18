/**
 * Hand mini apps the run record's wake store (spec `one-wake-and-watchers`
 * §7): the one place the extensions domain's wake port is set. The store lives
 * on the space side, so the port is built here, at boot, where both sides may
 * be imported.
 *
 * @module startup/steps/capability-wiring/extension-wakes
 */
import type { WakeStore } from '../../../services/runs/wakes/wake-store.js';
import { WakeStoreError } from '../../../services/runs/wakes/wake-types.js';
import type { RunStore } from '../../../services/runs/run-store.js';
import { chatKeyOf } from '../../../services/session/turn-port/index.js';
import { recordAudit, type RecordAuditInput } from '../../../services/record/audit/audit-trail.js';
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
 * @param audit - Where a registration's audit line goes: the audit trail.
 */
function wakesPortOver(
  wakes: WakeStore,
  runs: Pick<RunStore, 'liveRunOf'>,
  audit: (line: RecordAuditInput) => void
): ExtensionWakesPort {
  return {
    register: (input, binding) => {
      // The chat by the key its runs and queue rows use (§7.1), and the run the call was bound to.
      const saved = wakes.create({
        ...input,
        sessionId: chatKeyOf(input.sessionId),
        askedByRunId: binding.runId,
      });
      // Says how the run was bound, so a reader knows it is the chat's live run, not
      // provably the call's own, until C10 (DOR-4926) binds each call to its run.
      audit({
        action: 'wake.watch_registered',
        operation: 'create',
        outcome: 'ok',
        target: { type: 'wake_registration', id: saved.id, name: saved.id },
        change: [
          { field: 'state', after: 'active' },
          { field: 'runId', after: binding.runId },
          { field: 'runBinding', after: binding.how },
        ],
        summary: 'A mini app registered a watch for the chat whose tool call asked for it.',
      });
      return saved;
    },
    fire: (input) => wakes.fire(input),
    cancel: (registrationId, extensionId) =>
      wakes.end(registrationId, 'cancelled', 'app', extensionId),
    get: (registrationId, extensionId) => wakes.get(registrationId, extensionId),
    list: (filter, limit) => wakes.list(filter, limit),
    endForRemovedApp: (extensionId) => {
      let ended = 0;
      for (const registration of wakes.list({ extensionId, states: ['active'] })) {
        try {
          wakes.end(registration.id, 'ended', 'app_removed', extensionId);
          ended++;
        } catch (err) {
          // One that expired or was cancelled since the list must not leave the rest active.
          if (!(
            err instanceof WakeStoreError &&
            (err.code === 'ended' || err.code === 'not_found')
          ))
            throw err;
        }
      }
      return ended;
    },
    liveRunOf: (sessionId) => runs.liveRunOf(sessionId)?.id,
  };
}

/**
 * Set the server's wake port, once, from the installed run record.
 *
 * @param record - The run record's wake store and run store.
 * @param slot - The slot to fill; the server's own by default.
 * @param audit - Where a registration's audit line goes; the audit trail by default.
 */
export function wireExtensionWakes(
  record: { wakes: WakeStore; store: Pick<RunStore, 'liveRunOf'> },
  slot: WakesPortSlot = extensionWakes,
  audit: (line: RecordAuditInput) => void = (line) => void recordAudit(line)
): void {
  slot.set(wakesPortOver(record.wakes, record.store, audit));
}

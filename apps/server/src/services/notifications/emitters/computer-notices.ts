/**
 * What DorkOS tells the owner when a second copy of one of its computers dials
 * in while the first is connected (spec `space-computer-contract` §4.4, step
 * W7). The second copy is turned away; the first keeps running. The emitter is
 * the computer records' startup wiring (`startup/space-computers.ts`).
 *
 * Declared here and spread into the registry, like `remote-step-up-notifications.ts`.
 *
 * Once per run of refusals per computer, as the home's relay registry decides:
 * a copy that keeps dialling never adds a row, and a boot id a copy invents
 * cannot either. A row names the computer by the name a person gave it, names
 * the harmless causes first (an upgrade, a change of network), and says to link
 * it again otherwise: linking again gives it a new secret.
 *
 * @module services/notifications/emitters/computer-notices
 */
import type { NotificationRegistryEntry } from '../notification-registry.js';

/** The payload of the one kind, joined into `NotificationPayloads`. */
export interface ComputerNoticePayloads {
  /** A second copy of a computer dialled while the first was connected. */
  'computer.duplicate': {
    /** The computer's record, as `dork:host:<id>`. The subject. */
    hostId: string;
    /** The name a person gave it. */
    name: string;
  };
}

/** The one entry, spread into the registry's `ENTRIES`. */
export const COMPUTER_NOTICE_ENTRIES: {
  [K in keyof ComputerNoticePayloads]: NotificationRegistryEntry<K>;
} = {
  'computer.duplicate': {
    kind: 'computer.duplicate',
    // Notable: nothing waits on a person, but the owner should know a copy exists.
    tier: 'notable',
    storage: 'event',
    subjectType: 'system',
    locate: (p) => ({ subjectId: p.hostId }),
    title: (p) => `Another copy of ${p.name} tried to connect`,
    // Name the harmless causes first, so the notice does not alarm (Security, W7 review).
    body: () => 'If you just upgraded it or changed networks, ignore this. If not, link it again.',
    dedupeKey: (p) => `computer-duplicate:${p.hostId}`,
    relay: 'never',
  },
};

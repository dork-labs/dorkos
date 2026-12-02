/**
 * The Inbox line when this install's id file is missing or can't be read and
 * DorkOS can't make a new one (DOR-5604, review S-2, round 4 S-b).
 *
 * The id salts the agent id fold and owns this install's connections. While no
 * agent was folded from it, a bad file is simply written afresh. Once one was,
 * a new id would fold the same agent file to a different agent and strand
 * every connection, so DorkOS makes none: the fold stays off, agents whose
 * file names a hand-written id stay unregistered, and connections are
 * refused, not widened, until the file is back. The body says so and offers
 * no action that does not exist: with no backup, the person asks for help.
 *
 * Raised once per start while the file is missing, and said at most once in
 * the Inbox's 30 days. `relay: 'never'` keeps it in the app.
 *
 * @module services/notifications/emitters/install-id-missing
 */
import { INSTANCE_ID_FILENAME, instanceIdUnusable } from '../../../lib/instance-id.js';
import type { NotificationRegistryEntry } from '../notification-registry.js';
import { notify } from '../notification-service.js';

/** The payload of `install.id_missing`. */
export interface InstallIdMissingPayloads {
  'install.id_missing': {
    /** The file to put back, by name. */
    file: string;
  };
}

/** As long as the Inbox keeps a row (`NOTIFICATION_RETENTION_DAYS`, 30). */
const INSTALL_ID_MISSING_DEDUPE_MS = 30 * 24 * 60 * 60 * 1000;

/** The entry, spread into the registry's `ENTRIES`. */
export const INSTALL_ID_MISSING_ENTRIES: {
  'install.id_missing': NotificationRegistryEntry<'install.id_missing'>;
} = {
  'install.id_missing': {
    kind: 'install.id_missing',
    tier: 'notable',
    storage: 'event',
    subjectType: 'system',
    locate: () => ({ subjectId: 'install-id' }),
    title: () =>
      'Some agents and connections are paused: a DorkOS file is missing or can’t be read.',
    body: (p) =>
      `Restore ${p.file} to the DorkOS data folder, then restart. No backup? Ask for help.`,
    dedupeKey: () => 'install-id-missing',
    dedupeWindowMs: INSTALL_ID_MISSING_DEDUPE_MS,
    relay: 'never',
  },
};

/**
 * The notice this start owes the person, or `undefined` when the id is there.
 *
 * @returns The payload to raise as `install.id_missing`.
 */
export function installIdMissingNotice():
  InstallIdMissingPayloads['install.id_missing'] | undefined {
  return instanceIdUnusable() ? { file: INSTANCE_ID_FILENAME } : undefined;
}

/**
 * Tell the person, once, when this start found the id missing. Called at boot
 * once the notification service is wired; a no-op when the id is there.
 */
export function raiseInstallIdMissing(): void {
  const notice = installIdMissingNotice();
  if (notice) void notify('install.id_missing', notice);
}

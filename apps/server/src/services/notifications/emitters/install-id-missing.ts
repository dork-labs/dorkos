/**
 * The Inbox line when this install's id file is missing after agents were
 * folded from it (DOR-5604, review S-2).
 *
 * The id salts the agent id fold and owns this install's connections. A new
 * one would fold the same agent file to a different agent and strand every
 * connection, so DorkOS makes none: the fold stays off, agents whose file
 * names a hand-written id stay unregistered, and connections are refused, not
 * widened, until the file is back. Nothing else told the person why.
 *
 * Raised once per start while the file is missing, and said at most once in
 * the Inbox's 30 days. `relay: 'never'` keeps it in the app.
 *
 * @module services/notifications/emitters/install-id-missing
 */
import { INSTANCE_ID_FILENAME, instanceIdMissing } from '../../../lib/instance-id.js';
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
    title: () => 'Some agents and connections are paused: a DorkOS file is missing.',
    body: (p) => `Put ${p.file} back in the DorkOS data folder, then restart.`,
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
  return instanceIdMissing() ? { file: INSTANCE_ID_FILENAME } : undefined;
}

/**
 * Tell the person, once, when this start found the id missing. Called at boot
 * once the notification service is wired; a no-op when the id is there.
 */
export function raiseInstallIdMissing(): void {
  const notice = installIdMissingNotice();
  if (notice) void notify('install.id_missing', notice);
}

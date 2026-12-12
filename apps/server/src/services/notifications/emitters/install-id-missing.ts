/**
 * The Inbox line when this install's id file is missing or can't be read and
 * DorkOS can't make a new one (DOR-5604, review S-2, round 4 S-b), or when two
 * of the agent id fold's own records disagree (DOR-5632, P2).
 *
 * The id salts the agent id fold and owns this install's connections. While no
 * agent was folded from it, a bad file is simply written afresh. Once one was,
 * a new id would fold the same agent file to a different agent and strand
 * every connection, so DorkOS makes none: the fold stays off, agents whose
 * file names a hand-written id stay unregistered, and connections are
 * refused, not widened, until the file is back. A file that is there but is
 * not the one the agents were folded with counts the same. An agent already
 * folded runs: its records read through the fold's own audit entries
 * (DOR-5632). The body names the file and where it goes, and offers no action
 * that does not exist.
 *
 * Two records that disagree hold both agents at the default settings, rebuilt
 * from the audit log every start, with nothing that lifts it: the notice says
 * so, names both agents' folders, and asks the person to get help first.
 *
 * Raised once per start while the file is missing, and said at most once in
 * the Inbox's 30 days. `relay: 'never'` keeps it in the app.
 *
 * @module services/notifications/emitters/install-id-missing
 */
import { createHash } from 'node:crypto';
import { revealHiddenCharacters } from '@dorkos/shared/marketplace-schemas';
import { INSTANCE_ID_FILENAME, instanceIdUnusable } from '../../../lib/instance-id.js';
import type { NotificationRegistryEntry } from '../notification-registry.js';
import { notify } from '../notification-service.js';

/** The payload of `install.id_missing`. */
export interface InstallIdMissingPayloads {
  'install.id_missing': {
    /** The file to put back, by name. */
    file: string;
    /**
     * Two of the fold's own records disagree about an agent's id, rather than
     * the file being unusable (DOR-5632, Security's P2): both agents are held.
     */
    conflict?: true;
    /** For a conflict: the folders of both agents, as their records and rows name them. */
    folders?: string[];
  };
}

/**
 * A folder as the notice shows it: every hidden character, and every control
 * character (C0, DEL and C1) that would break its line or draw as nothing,
 * written out by its code point. A folder name is an agent's own text.
 */
function shownFolder(folder: string): string {
  return revealHiddenCharacters(folder).replace(
    // eslint-disable-next-line no-control-regex -- the control characters are what is matched
    /[\u0000-\u001f\u007f-\u009f]/g,
    (ch) => `<U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`
  );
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
    // Only what is surely paused: connections, and agents whose own file still
    // holds a hand-written id (DOR-5632). A folded agent runs, its records read
    // through the fold's own entries. A conflict holds both agents at the
    // defaults; they run, and nothing lifts it, so the notice asks for help.
    title: (p) =>
      p.conflict
        ? 'Two records claim one agent’s id, so both agents keep only default settings.'
        : 'Connections are paused: a DorkOS file is missing, changed or can’t be read.',
    // One folder a line: the Inbox keeps this body's line breaks.
    body: (p) =>
      p.conflict
        ? [
            'Nothing was picked for you. Ask for help before you change either folder.',
            ...(p.folders ?? []).map(shownFolder),
          ].join('\n')
        : `Some agents wait too. Restore the original ${p.file} to the DorkOS data folder, then restart.`,
    // A different conflict, with other folders, is news inside the 30 days.
    dedupeKey: (p) =>
      p.conflict
        ? `agent-id-fold-conflict:${createHash('sha256')
            .update(JSON.stringify([...(p.folders ?? [])].sort()))
            .digest('hex')
            .slice(0, 16)}`
        : 'install-id-missing',
    dedupeWindowMs: INSTALL_ID_MISSING_DEDUPE_MS,
    relay: 'never',
  },
};

/**
 * The notice this start owes the person, or `undefined` when the id is there.
 *
 * @returns The payload to raise as `install.id_missing`.
 * @internal Exported for testing.
 */
export function installIdMissingNotice():
  InstallIdMissingPayloads['install.id_missing'] | undefined {
  return instanceIdUnusable() ? { file: INSTANCE_ID_FILENAME } : undefined;
}

let foldConflict: string[] | undefined;

/**
 * The boot fold found two of its own records disagreeing (P2): say so at boot.
 *
 * @param folders - The folders of the agents it holds.
 */
export function noteAgentIdFoldConflict(folders: readonly string[]): void {
  foldConflict = [...new Set(folders)];
}

/**
 * Forget a noted conflict. For tests only.
 *
 * @internal Exported for testing.
 */
export function resetAgentIdFoldConflictForTests(): void {
  foldConflict = undefined;
}

/**
 * The notice a noted conflict owes the person, or `undefined` when none was.
 *
 * @returns The payload to raise as `install.id_missing`.
 * @internal Exported for testing.
 */
export function agentIdFoldConflictNotice():
  InstallIdMissingPayloads['install.id_missing'] | undefined {
  return foldConflict
    ? { file: INSTANCE_ID_FILENAME, conflict: true, folders: foldConflict }
    : undefined;
}

/**
 * Tell the person, once, when this start found the id missing, or the fold's
 * records disagreeing. Called at boot once the notification service is wired;
 * a no-op when neither is true.
 */
export function raiseInstallIdMissing(): void {
  const notice = installIdMissingNotice();
  if (notice) void notify('install.id_missing', notice);
  const conflict = agentIdFoldConflictNotice();
  if (conflict) void notify('install.id_missing', conflict);
}

/**
 * What DorkOS tells the person when an agent's folder holds files whose names
 * say they are secrets (DOR-3292). The emitter is
 * `services/core/secret-file-scan/secret-file-scan-service.ts`.
 *
 * Declared here and spread into the registry, like `web-device-notifications.ts`.
 *
 * No rule keeps an agent from reading a file inside its own folder, so the
 * only honest thing is to say so. The row names files by path, never by
 * contents, and only the person reads notifications. It never reaches a phone
 * or a room. Once per set of files for as long as the inbox keeps a row (its
 * retention): the dedupe key is the agent and a hash of the paths, so the same
 * files stay quiet across restarts, a new one is said at once, and files still
 * there after that are said again as a reminder.
 *
 * The same shape says when a folder's allow list is too long to approve
 * ({@link FOLDER_RULES_TOO_LONG_ENTRIES}).
 *
 * @module services/notifications/secret-file-notifications
 */
import { shownName } from '@dorkos/shared/untrusted-text';
import type { NotificationRegistryEntry } from './notification-registry.js';

/** The payload of the one kind, joined into `NotificationPayloads`. */
export interface SecretFilePayloads {
  /** An agent's folder holds secret-looking files it can read. */
  'agent.secret_files': {
    /** The agent. The subject. */
    agentId: string;
    /** Its display name. */
    agentName: string;
    /**
     * Paths relative to the agent's folder, at most `SECRET_FILES_LISTED` (the scan's),
     * with control and direction characters already replaced. Never contents.
     */
    files: string[];
    /** How many were found, which may be more than are listed. */
    total: number;
    /** A hash of every path found, so the same set is said once. */
    fingerprint: string;
  };
}

/** How many paths the row's meta line names before it says "+N more". */
const SECRET_FILES_IN_META = 2;

/**
 * The row's meta line when there are several files: the first few paths, then
 * how many more, e.g. `.env · apps/web/.env.local · +2 more`. Nothing for one
 * file, which the title already names.
 *
 * @param p - The notice's payload.
 */
export function secretFilesMeta(p: SecretFilePayloads['agent.secret_files']): string | undefined {
  if (p.total <= 1) return undefined;
  const named = p.files.slice(0, SECRET_FILES_IN_META).map(shownName);
  const more = p.total - named.length;
  return [...named, ...(more > 0 ? [`+${more} more`] : [])].join(' · ');
}

/**
 * As long as the inbox keeps a row (`NOTIFICATION_RETENTION_DAYS`, 30): a
 * longer window would claim a silence the store cannot keep, since dedupe
 * reads the stored rows. Written out, not imported, because the store imports
 * the registry; a test pins the two together.
 */
export const SECRET_FILES_DEDUPE_MS = 30 * 24 * 60 * 60 * 1000;

/** The one entry, spread into the registry's `ENTRIES`. */
export const SECRET_FILE_ENTRIES: {
  [K in keyof SecretFilePayloads]: NotificationRegistryEntry<K>;
} = {
  'agent.secret_files': {
    kind: 'agent.secret_files',
    // Notable: it lands in the inbox and never reaches a phone.
    tier: 'notable',
    storage: 'event',
    subjectType: 'agent',
    locate: (p) => ({ subjectId: p.agentId, agentId: p.agentId }),
    // One file: its path inside the folder, so `apps/web/.env` is not just `.env`.
    title: (p) =>
      p.total === 1 && p.files[0]
        ? `${p.agentName} can read ${shownName(p.files[0])} in its folder`
        : `${p.agentName} can read ${p.total} secret files in its folder`,
    // The designer's `row.line.unbounded` (spec v0.3.6): no advice the agent
    // can step around. Today it reads outside its folder too (Full, and the
    // shell until DOR-3300), so moving a file keeps it out of searches through
    // the folder and nothing more, and the line says exactly that.
    // It ends on what the person does, by hand: there is no Move action (part 1).
    body: (p) =>
      p.total === 1
        ? `Move it out of its folder to keep it out of its searches. ${p.agentName} may still be able to read it.`
        : `Move them out of its folder to keep them out of its searches. ${p.agentName} may still be able to read them.`,
    dedupeKey: (p) => `secret-files:${p.agentId}:${p.fingerprint}`,
    dedupeWindowMs: SECRET_FILES_DEDUPE_MS,
    relay: 'never',
  },
};

/** The payload of `agent.folder_rules_too_long`. */
export interface FolderRulesTooLongPayloads {
  'agent.folder_rules_too_long': {
    /** The agent whose folder holds the list. The subject. */
    agentId: string;
    /** Its display name. */
    agentName: string;
    /** A hash of the list, so the same list is said once and a changed one again. */
    hash: string;
  };
}

/**
 * As long as the Inbox keeps a row (`NOTIFICATION_RETENTION_DAYS`, 30): dedupe
 * reads the stored rows, so a longer window would claim a silence the store
 * cannot keep. A list still too long a month later is said again, once.
 *
 * @internal Exported for testing.
 */
export const FOLDER_RULES_TOO_LONG_DEDUPE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The Inbox line when an agent's folder allow list is too long for its
 * approval card (DOR-4455), spread into the registry's `ENTRIES`.
 *
 * A person may only approve what they can read in full, so a list whose card
 * would lose a word is never asked about and never applies
 * (`cardShowsWholeList`). Security's ruling (Nov 15): say so, naming the agent;
 * never shorten, fold or scroll the list on a card.
 *
 * Raised from the launch (`runtimes/claude-code/folder-settings/launch-folder-allows.ts`),
 * at most once per agent and list for as long as the Inbox keeps the row: 30
 * days, or sooner on an Inbox past its row cap, when it may be said again. Only
 * the person reads the Inbox, and `relay: 'never'` keeps it off phones and chat
 * apps. The payload carries the agent and a hash of its list, never the rules.
 */
export const FOLDER_RULES_TOO_LONG_ENTRIES: {
  'agent.folder_rules_too_long': NotificationRegistryEntry<'agent.folder_rules_too_long'>;
} = {
  'agent.folder_rules_too_long': {
    kind: 'agent.folder_rules_too_long',
    // Notable: it lands in the Inbox and never reaches a phone.
    tier: 'notable',
    storage: 'event',
    subjectType: 'agent',
    locate: (p) => ({ subjectId: p.agentId, agentId: p.agentId }),
    // The designer's words (DOR-4455). No possessive, so no name ends in "s's".
    title: (p) => `Folder rules for ${shownName(p.agentName)} are too long to approve.`,
    // It leads with what is true now: the rules are off. No page shows them
    // yet, so it names where they live: both settings files in the folder's
    // `.claude/` (`FOLDER_SETTINGS_FILES`).
    body: () =>
      "They don't apply until shortened. Edit the allow lists in its .claude settings files.",
    dedupeKey: (p) => `folder-rules-too-long:${p.agentId}:${p.hash}`,
    dedupeWindowMs: FOLDER_RULES_TOO_LONG_DEDUPE_MS,
    relay: 'never',
  },
};

/**
 * The owner's two notices about Files on this computer, the switch that gives a
 * program (an API key) files. Raised by
 * `services/core/auth/programs/files-notice.ts`:
 *
 * - `program.files_unset` names the programs that read all chats and whose
 *   switch was never set. `standing-recorded`: one row when it begins and one
 *   when each is set, as `program.carried_over` has.
 * - `program.own_chats_files` says once that a program set to Its own chats
 *   can't add a folder as an agent. Nothing is left to set, so it is an event.
 *
 * Both stay in the app, carry names and never a key.
 *
 * @module services/notifications/emitters/programs/program-files
 */
import type { NotificationActionDTO } from '@dorkos/shared/notification-schemas';
import type { NotificationRegistryEntry } from '../../notification-registry.js';
import { namedPrograms } from './program-carried-over.js';

/** The payloads of the two notices. */
export interface ProgramFilesPayloads {
  'program.files_unset': {
    /** When this episode began: the row that opens it and the row that closes it share it. */
    since: string;
    /** The first few programs left, by the owner's names. */
    names: string[];
    /** How many were left when it was raised, which may be more than are named. */
    total: number;
    /** When the last one was set. Only on the row that closes the episode. */
    clearedAt?: string;
  };
  'program.own_chats_files': {
    /** The first few programs it is about, by the owner's names. */
    names: string[];
    /** How many it is about, which may be more than are named. */
    total: number;
    /** When it was raised. */
    since: string;
  };
}

const REVIEW: NotificationActionDTO[] = [{ id: 'open', label: 'Review', style: 'primary' }];

/** The entries, spread into the registry's `ENTRIES`. */
export const PROGRAM_FILES_ENTRIES: {
  [K in keyof ProgramFilesPayloads]: NotificationRegistryEntry<K>;
} = {
  'program.files_unset': {
    kind: 'program.files_unset',
    tier: 'notable',
    storage: 'standing-recorded',
    subjectType: 'system',
    locate: () => ({ subjectId: 'programs:files' }),
    title: (p) =>
      p.clearedAt
        ? 'Files are set for every program'
        : `Files are now a separate choice for ${namedPrograms(p)}`,
    body: (p) =>
      p.clearedAt
        ? undefined
        : 'They need Files turned on to read files or add a folder as an agent. ' +
          'They also need it to start chats outside your agents’ folders.',
    actions: (p) => (p.clearedAt ? [] : REVIEW),
    dedupeKey: (p) => `program-files:${p.since}`,
    // Zero: the two rows of an episode share this key on purpose.
    dedupeWindowMs: 0,
    relay: 'never',
  },
  'program.own_chats_files': {
    kind: 'program.own_chats_files',
    tier: 'notable',
    storage: 'event',
    subjectType: 'system',
    locate: () => ({ subjectId: 'programs:own-chats-files' }),
    title: (p) => `${namedPrograms(p)} can’t add folders as agents`,
    body: () => 'Programs set to Its own chats can’t add a folder as an agent. You can.',
    actions: () => REVIEW,
    dedupeKey: (p) => `program-own-chats-files:${p.since}`,
    dedupeWindowMs: 0,
    relay: 'never',
  },
};

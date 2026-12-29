/**
 * The owner's notice about programs carried over from before programs existed
 * (spec `send-to-an-agent` §8.5, DOR-5313). Raised and closed by
 * `services/core/auth/programs/carried-over-notice.ts`: raised while any
 * carried-over program is left, closed once each one's reach is set.
 *
 * `standing-recorded` (see `RecordedStandingKind`): one row when it begins and
 * one when it ends, sharing one dedupe key per episode, so the Inbox holds one
 * open notice however often the server restarts, never a pile. The names are
 * the owner's own, as plain text with control and direction characters
 * replaced; `relay: 'never'` keeps it in the app, and no key or key characters
 * ever reach it.
 *
 * Declared here and spread into the registry, like `composio-write-notice.ts`.
 *
 * @module services/notifications/emitters/programs/program-carried-over
 */
import type { NotificationActionDTO } from '@dorkos/shared/notification-schemas';
import type { NotificationRegistryEntry } from '../../notification-registry.js';

/** The payload of `program.carried_over`. */
export interface ProgramCarriedOverPayloads {
  'program.carried_over': {
    /** When this episode began: the one row that opens it and the one that closes it share it. */
    since: string;
    /** The first few programs left, by the owner's names. */
    names: string[];
    /** How many were left when it was raised, which may be more than are named. */
    total: number;
    /** When the last one was set. Only on the row that closes the episode. */
    clearedAt?: string;
  };
}

const REVIEW: NotificationActionDTO[] = [{ id: 'open', label: 'Review', style: 'primary' }];

/** A name as the owner may read it: control and direction characters replaced. */
function shown(name: string): string {
  return name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '?');
}

/**
 * The programs a notice names, as one phrase: "A and B", or "A, B, C and 2 more".
 *
 * @param p - The first few names, by the owner's names, and how many there are in all.
 */
export function namedPrograms(p: { names: string[]; total: number }): string {
  const names = p.names.map(shown);
  const more = p.total - names.length;
  return more > 0 ? `${names.join(', ')} and ${more} more` : names.join(' and ');
}

/** The title: on the open row, the programs left, in words that stay true once they're set. */
function titleOf(p: ProgramCarriedOverPayloads['program.carried_over']): string {
  if (p.clearedAt) return 'Every program from before the update is set';
  return `${namedPrograms(p)} kept access to all chats`;
}

/** The entry, spread into the registry's `ENTRIES`. */
export const PROGRAM_CARRIED_OVER_ENTRIES: {
  'program.carried_over': NotificationRegistryEntry<'program.carried_over'>;
} = {
  'program.carried_over': {
    kind: 'program.carried_over',
    // Notable: in the Inbox, never a phone, and nothing is stuck while it stands.
    tier: 'notable',
    storage: 'standing-recorded',
    subjectType: 'system',
    locate: () => ({ subjectId: 'programs:carried-over' }),
    title: titleOf,
    // The spec's line, word for word (§8.5), while it stands.
    body: (p) => (p.clearedAt ? undefined : 'They can read every chat, until you change that.'),
    actions: (p) => (p.clearedAt ? [] : REVIEW),
    dedupeKey: (p) => `program-carried-over:${p.since}`,
    // Zero, as `shell.check_down` has: the two rows of an episode share this key on purpose.
    dedupeWindowMs: 0,
    relay: 'never',
  },
};

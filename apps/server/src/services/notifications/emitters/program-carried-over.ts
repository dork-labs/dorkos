/**
 * The Inbox line about programs an upgrade carried over (spec
 * `send-to-an-agent` §8.5, DOR-5313). Said by
 * `services/core/auth/programs/carried-over-notice.ts`, at boot and whenever a
 * program's reach changes or a program goes, while any carried-over program is
 * left.
 *
 * Declared here and spread into the registry, like `composio-write-notice.ts`.
 *
 * Its dedupe key is the set of programs left, so it is said again at once when
 * the set shrinks, again each week while it stands, and never once none is
 * left. The names are the owner's own, as plain text with control characters
 * replaced; `relay: 'never'` keeps it in the app, and no key or key characters
 * ever reach it.
 *
 * @module services/notifications/emitters/program-carried-over
 */
import type { NotificationActionDTO } from '@dorkos/shared/notification-schemas';
import type { NotificationRegistryEntry } from '../notification-registry.js';

/** The payload of `program.carried_over`. */
export interface ProgramCarriedOverPayloads {
  'program.carried_over': {
    /** The first few programs left, by the owner's names. */
    names: string[];
    /** How many are left, which may be more than are named. */
    total: number;
    /** A hash of every program id left, so the same set is said once a week. */
    fingerprint: string;
  };
}

/** A week: how often the same set is said again while it stands. */
export const CARRIED_OVER_DEDUPE_MS = 7 * 24 * 60 * 60 * 1000;

const ACTIONS: NotificationActionDTO[] = [{ id: 'open', label: 'Review', style: 'primary' }];

/** A name as the owner may read it: control and direction characters replaced. */
function shown(name: string): string {
  return name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '?');
}

/** The notice's title: the programs left, by name. */
function titleOf(p: ProgramCarriedOverPayloads['program.carried_over']): string {
  const names = p.names.map(shown);
  const more = p.total - names.length;
  const named = more > 0 ? `${names.join(', ')} and ${more} more` : names.join(' and ');
  return p.total === 1 ? `${named} reaches all chats` : `${named} reach all chats`;
}

/** The entry, spread into the registry's `ENTRIES`. */
export const PROGRAM_CARRIED_OVER_ENTRIES: {
  'program.carried_over': NotificationRegistryEntry<'program.carried_over'>;
} = {
  'program.carried_over': {
    kind: 'program.carried_over',
    // Notable: in the inbox, never a phone, and nothing waits on it.
    tier: 'notable',
    storage: 'event',
    subjectType: 'system',
    locate: () => ({ subjectId: 'programs:carried-over' }),
    title: titleOf,
    // The spec's line, word for word (§8.5).
    body: () =>
      'These programs run at the lowest level and reach all chats. Change them in Settings.',
    actions: () => ACTIONS,
    dedupeKey: (p) => `program-carried-over:${p.fingerprint}`,
    dedupeWindowMs: CARRIED_OVER_DEDUPE_MS,
    relay: 'never',
  },
};

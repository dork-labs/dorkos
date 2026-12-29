/**
 * The notification kinds stored as standing conditions, for the registry test.
 *
 * @module services/notifications/__tests__/standing-kinds
 */
import type { NotificationKind } from '@dorkos/shared/notification-schemas';

/**
 * The kinds ADR 260819-234828 says are standing conditions — the three it named,
 * plus `approval.pending`, which DOR-1570 brought onto the same discipline so a
 * destructive capability waiting on a person can reach the escalation ladder,
 * plus `signin.required`, which DOR-1657 did the same for once the sign-in watch
 * gained a store that answers "is this credential still dead?" and an edge where
 * it stops being one, plus `extension.approval` (DOR-2517), whose "is it still
 * waiting?" store is the extension manager.
 */
export const STANDING: NotificationKind[] = [
  'ask.pending',
  'schedule.parked',
  'approval.pending',
  'session.error',
  'signin.required',
  'shell.check_down',
  'program.carried_over',
  'program.files_unset',
  'extension.approval',
  'extension.decision',
];

/** What a notice about programs (API keys) carries. */
const NOTICE = { since: '2026-11-29T00:00:00Z', names: ['Nightly report'], total: 1 };

/** A payload for each. */
export const PROGRAM_PAYLOADS = {
  'program.carried_over': NOTICE,
  'program.files_unset': NOTICE,
  'program.own_chats_files': NOTICE,
};

/** How loud each is: what a program reaches, and its files, are for the owner to set. */
export const PROGRAM_TIERS = {
  'program.carried_over': 'notable',
  'program.files_unset': 'notable',
  'program.own_chats_files': 'notable',
} as const;

/** The two that stand until the owner sets each program, and record both ends. */
export const RECORDED_PROGRAMS = ['program.carried_over', 'program.files_unset'];

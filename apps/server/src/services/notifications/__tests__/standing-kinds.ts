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
  'extension.approval',
  'extension.decision',
];

/**
 * The record writers' `notice` port (spec `computer-side-starts-alone` §5.5,
 * step C13-3): a notice a computer reported, rendered and raised from the
 * space side's own notification registry.
 *
 * A notice record carries ids, numbers, times and flags, never words (security
 * M4). Every word here is the space side's: an agent's name from its own
 * directory, an account's from the usage store, the fixed copy of each kind.
 * The one text field is a new device's label, which a computer reports: it is
 * capped, cleaned of control and direction characters, and kept on the row as
 * the computer's (S-D, S12).
 *
 * @module services/notifications/computer-records/notice-port
 */
import type { ComputerRecordOf } from '@dorkos/shared/computer-records';
import { logger } from '../../../lib/logger.js';
import type { RecordAgent } from '../../runs/records/index.js';
import { writeAccountNotice } from '../emitters/run-lifecycle.js';
import { armEscalation } from '../escalation-service.js';
import { notify, resolveStanding } from '../notification-service.js';

/**
 * The most characters of a computer's label for a device a row shows.
 *
 * @internal Exported for testing.
 */
export const DEVICE_LABEL_MAX = 64;

/** What a row says when a computer's label for a device has nothing left to show. */
const NO_DEVICE_LABEL = 'A browser';

/**
 * Characters a row never shows: controls, format characters (which include every
 * direction mark and override, and the zero-width ones), and line and paragraph separators.
 */
const UNSHOWN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/**
 * A computer's label for a device, as a row may show it: control, format
 * (direction and zero-width) and separator characters dropped, then capped at
 * {@link DEVICE_LABEL_MAX} characters. A normal label passes unchanged.
 *
 * @param label - The label as the computer reported it.
 * @internal Exported for testing.
 */
export function deviceLabel(label: string): string {
  const shown = [...label.replace(UNSHOWN, '').trim()].slice(0, DEVICE_LABEL_MAX).join('').trim();
  return shown.length > 0 ? shown : NO_DEVICE_LABEL;
}

/** Log a notice the pipeline could not raise; recording never fails the computer's work. */
function logFailure(kind: string) {
  return (err: unknown) => {
    logger.warn('[notice-port] a computer’s notice could not be raised', {
      kind,
      error: err instanceof Error ? err.message : String(err),
    });
  };
}

/**
 * Raise one notice a computer reported.
 *
 * @param record - The checked notice record.
 * @param agent - The record's agent from the space's directory, for a notice about one.
 * @param computer - The linked computer a sign-in was reported from, and what the space calls it.
 * @param computer.hostId - The computer, as a `dork:host:` reference.
 * @param computer.name - What the space calls it.
 */
export function writeComputerNotice(
  record: ComputerRecordOf<'notice'>,
  agent: RecordAgent | undefined,
  computer?: { hostId: string; name: string }
): void {
  const { notice } = record;
  switch (notice.notificationKind) {
    case 'agent.folder_rules_too_long':
      // The writer refuses before this when the directory does not know the agent.
      if (!agent) return;
      void notify(notice.notificationKind, {
        agentId: notice.agentId,
        agentName: agent.name,
        hash: notice.hash,
      }).catch(logFailure(notice.notificationKind));
      return;
    case 'shell.check_down': {
      const since = new Date(notice.since).toISOString();
      if (notice.phase === 'down') {
        const down = { since, full: notice.full };
        void notify(notice.notificationKind, down).catch(logFailure(notice.notificationKind));
        if (record.escalate === true) armEscalation(notice.notificationKind, down);
        return;
      }
      void resolveStanding(
        notice.notificationKind,
        { since, full: notice.full, clearedAt: new Date(record.at).toISOString() },
        { outcome: 'cleared' }
      ).catch(logFailure(notice.notificationKind));
      return;
    }
    case 'web.new_device':
      void notify(
        notice.notificationKind,
        notice.deviceRef !== undefined && notice.label !== undefined
          ? { deviceRef: notice.deviceRef, label: deviceLabel(notice.label), labelFrom: 'computer' }
          : { severalSince: notice.severalSince! }
      ).catch(logFailure(notice.notificationKind));
      return;
    case 'account.signin_review':
      // The writer refuses before this when no other computer reported it.
      if (!computer) return;
      void notify(notice.notificationKind, {
        onComputer: computer.hostId,
        accountName: computer.name,
        change: notice.change,
        ...(notice.orgChanged !== undefined ? { orgChanged: notice.orgChanged } : {}),
        fingerprint: notice.fingerprint,
      }).catch(logFailure(notice.notificationKind));
      return;
    case 'account.limited':
    case 'account.reset':
      writeAccountNotice(record);
      return;
  }
}

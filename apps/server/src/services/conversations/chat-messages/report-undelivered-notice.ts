/**
 * The Inbox event raised when a spin-off report cannot reach the chat that
 * started it (DOR-3561). The emitter is `report-undelivered.ts`, called from
 * `chat-message-wiring.ts`. It is notable because nothing waits on the person;
 * they open the spin-off chat to read the report.
 *
 * Declared beside its emitter and spread into the registry through
 * `notifications/declared-entries.ts`, like `mesh/global-mcp/global-mcp-tool-added-notice.ts`.
 * Types only: importing it never loads the notification service.
 *
 * @module services/conversations/chat-messages/report-undelivered-notice
 */
import type { SessionStaysOn } from '@dorkos/shared/schemas';
import type { NotificationActionDTO } from '@dorkos/shared/notification-schemas';
import type { NotificationRegistryEntry } from '../../notifications/notification-registry.js';

/** The payload of the undelivered-report kind, joined into `NotificationPayloads`. */
export interface ReportUndeliveredPayloads {
  /** A spin-off report exhausted every delivery attempt. */
  'report.undelivered': {
    /** The spin-off chat whose report did not arrive. */
    sessionId: string;
    /** The chat that started the spin-off and did not receive its report. */
    parentSessionId: string;
    /** The title of the spin-off chat. */
    sessionLabel: string;
    /** The agent that owns the spin-off, when known. */
    agentId?: string;
    /** Why the report went. */
    reason:
      | 'finished'
      | 'failed'
      | 'stopped'
      | 'limit'
      | 'needs-you'
      | 'holding'
      | 'never-started'
      | 'started-late';
    /** ISO time when report-back gave up. */
    at: string;
    /** Stable outbox identity and ambiguous-delivery wording. */
    reportId?: string;
    deliveryUnknown?: boolean;
    recoveryUnavailable?: boolean;
    /** The computer the parent chat stays on, when it does (W18). */
    parentStaysOn?: SessionStaysOn;
  };
}

/** The one place to read a report that did not reach its parent chat. */
const OPEN_CHAT_ACTION: NotificationActionDTO[] = [
  { id: 'open-chat', label: 'Open chat', style: 'primary' },
];

/** The card's body: what became of the report. */
function whyNotArrived(p: ReportUndeliveredPayloads['report.undelivered']): string {
  if (p.recoveryUnavailable) {
    return 'This report can’t resume after a restart. Open the chat to check it.';
  }
  if (p.deliveryUnknown) {
    return 'Delivery couldn’t be confirmed. Open the chat to read the report.';
  }
  if (p.parentStaysOn) {
    const computer = p.parentStaysOn.computerName ?? 'another computer';
    return `This report couldn’t reach its parent chat, which stays on ${computer}.`;
  }
  return 'It never reached the chat that started it. Open the chat to read it.';
}

/** How long one card speaks for every report of a spin-off whose parent chat stays elsewhere: a day. */
const STAYS_DEDUPE_MS = 24 * 60 * 60 * 1000;

/**
 * What makes two cards the same: the report, or, while the parent chat stays
 * on another computer, the spin-off and that parent. Every later report fails
 * the same way, and each one's outcome stays on its outbox row.
 */
function sameCard(p: ReportUndeliveredPayloads['report.undelivered']): string {
  if (p.parentStaysOn && !p.recoveryUnavailable && !p.deliveryUnknown)
    return `report-undelivered:stays:${p.sessionId}:${p.parentSessionId}`;
  return `report-undelivered:${p.reportId ?? `${p.sessionId}:${p.at}`}`;
}

/** The undelivered-report entry, spread into the registry's `ENTRIES`. */
export const REPORT_UNDELIVERED_ENTRIES: {
  [K in keyof ReportUndeliveredPayloads]: NotificationRegistryEntry<K>;
} = {
  'report.undelivered': {
    kind: 'report.undelivered',
    tier: 'notable',
    storage: 'event',
    subjectType: 'session',
    locate: (p) => ({
      subjectId: p.sessionId,
      sessionId: p.sessionId,
      ...(p.agentId ? { agentId: p.agentId } : {}),
    }),
    title: (p) =>
      p.recoveryUnavailable
        ? 'Report recovery unavailable'
        : p.deliveryUnknown
          ? `A report from ${p.sessionLabel} needs checking`
          : `A report from ${p.sessionLabel} didn't arrive`,
    body: whyNotArrived,
    actions: () => OPEN_CHAT_ACTION,
    dedupeKey: sameCard,
    dedupeWindowMs: STAYS_DEDUPE_MS,
    relay: 'never',
  },
};

/**
 * How the relay writes to the audit log: every relayed action as the owner,
 * on the `relay` surface, naming the chat but never what was said, and
 * readable by the owner alone, like the chats themselves.
 *
 * Three of them are the relay's own events (spec `space-computer-contract` §5.7, step W14): a new
 * device, and an approvals passkey added or removed. On a Mac (nothing in the slot) each stays
 * today's row: they are the Mac's own acts. A refusal from the home is not one: its home hears of
 * it in the computer's next status (`index.ts` `homeRefusalRun`), and it stays this computer's row. On a computer whose home is
 * another, its entry (step W20) installs {@link computerRelayEvents}: each becomes a `relay_event`
 * record, ids only, acted by the computer itself, which its home writes for its owner alone.
 * Every other relay row stays where it is, as does an event that could not be sent.
 *
 * @module services/core/session-relay/relay-audit
 */
import { createHash } from 'node:crypto';
import type { ComputerRecordOf } from '@dorkos/shared/computer-records';
import type {
  AuditActor,
  AuditChange,
  AuditOperation,
  AuditOutcome,
} from '@dorkos/shared/audit-schemas';
import { logger } from '../../../lib/logger.js';
import type { RecordAuditInput } from '../../record/audit/audit-trail.js';
import {
  recordProducer,
  THIS_COMPUTER,
  type NoticeWarn,
} from '../record-producer/record-producer.js';

/** One relayed action, as the request server describes it. */
export interface RelayAuditEntry {
  action: string;
  operation: AuditOperation;
  outcome: AuditOutcome;
  summary: string;
  /** A short reason a refusal names, never anything from the request. */
  error?: string;
  sessionId?: string | undefined;
  target?: { type: string; id: string };
  /** What was decided, by hash and label only: never what was said or the tool's input. */
  change?: AuditChange[];
}

/** Who the audit log names for a relayed action, and its writer. */
export interface RelayAuditDeps {
  /** The owner of this computer, as the audit log names them. */
  owner: () => AuditActor;
  /** Write one audit entry. */
  recordAudit: (input: RecordAuditInput) => void;
}

/**
 * Record one relayed action as the owner, on the relay surface. On a computer whose home is
 * another, its relay events go to that home instead (below). Never throws.
 *
 * @param deps - The owner, and the audit log's writer.
 * @param entry - What happened.
 */
export function recordRelayAudit(deps: RelayAuditDeps, entry: RelayAuditEntry): void {
  try {
    if (sentRelayEventHome(entry)) return;
    const actor = deps.owner();
    const { sessionId, target, ...rest } = entry;
    deps.recordAudit({
      ...rest,
      actor,
      source: { surface: 'relay', ...(sessionId ? { sessionId } : {}) },
      target: target ?? (sessionId ? { type: 'session', id: sessionId } : null),
      visibility: 'participants',
      participants: [actor.accountId],
    });
  } catch (error) {
    logger.warn('[SessionRelay] Could not record a relayed action', {
      error: (error as Error).name,
    });
  }
}

/** One relay event, as its home reads it: an action and its one id field. */
type RelayEvent = Omit<ComputerRecordOf<'relay_event'>, 'kind' | 'actor' | 'at'>;

/** The relay row an event comes from: its action and its target. */
type RelayRow = Pick<RelayAuditEntry, 'action' | 'target'>;

/** What the slot holds: the computer's half, or nothing on a Mac. */
type RelayEventReporter = (event: RelayEvent) => boolean;

let reporter: RelayEventReporter | undefined;

/**
 * Install the computer's half (step W20), or take it back with `undefined`.
 *
 * @param next - {@link computerRelayEvents}'s reporter.
 * @public Staged for W20 (DOR-5292): the computer's entry installs it.
 */
export function setRelayEventReporter(next: RelayEventReporter | undefined): void {
  reporter = next;
}

/** A computer's own id for a key or a device: as it is when it is an id, else its digest. */
function idOf(id: string): string {
  return /^[A-Za-z0-9._:-]{1,200}$/u.test(id)
    ? id
    : `sha256:${createHash('sha256').update(id).digest('hex').slice(0, 32)}`;
}

/** The event a relay row is, or `undefined` for every row that stays where it is. */
function eventOf(row: RelayRow): RelayEvent | undefined {
  const id = row.target?.id;
  switch (row.action) {
    case 'relay.device.new':
      return id ? { action: 'computer_relay.device.new', deviceRef: idOf(id) } : undefined;
    case 'relay.passkey.added':
      return id ? { action: 'computer_relay.passkey.added', keyRef: idOf(id) } : undefined;
    case 'relay.passkey.removed':
      return id ? { action: 'computer_relay.passkey.removed', keyRef: idOf(id) } : undefined;
    default:
      return undefined;
  }
}

/**
 * Send one relay row to this computer's home, when the computer's half is
 * installed and the row is one of the three events.
 *
 * @param row - The relay row, as today's writer has it.
 * @returns Whether it went to the home, so today's row is not also written here.
 */
function sentRelayEventHome(row: RelayRow): boolean {
  const event = reporter ? eventOf(row) : undefined;
  return event !== undefined && reporter!(event);
}

/** The relay's events, declared as this module loads so boot's check sees them (R4). */
const RELAY_EVENTS = 'relay-events';
recordProducer(RELAY_EVENTS, ['relay_event']);

/**
 * The computer's half of the slot, for its entry to install (step W20): each
 * event as a `relay_event` record, acted by the computer itself.
 *
 * @param warn - Where an event that cannot be sent is said.
 * @param now - The computer's clock.
 * @returns The reporter {@link setRelayEventReporter} takes.
 * @public Staged for W20 (DOR-5292): the computer's entry installs it.
 */
export function computerRelayEvents(
  warn: NoticeWarn,
  now: () => number = Date.now
): RelayEventReporter {
  const report = recordProducer(RELAY_EVENTS, ['relay_event']);
  return (event) => {
    try {
      report({
        kind: 'relay_event',
        actor: THIS_COMPUTER,
        at: now(),
        ...event,
      } as ComputerRecordOf<'relay_event'>);
      return true;
    } catch (error) {
      warn('[record-producer] a relay event could not be recorded', {
        producer: RELAY_EVENTS,
        action: event.action,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  };
}

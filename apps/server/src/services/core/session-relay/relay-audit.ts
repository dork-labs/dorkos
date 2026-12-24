/**
 * How the relay writes to the audit log: every relayed action as the owner,
 * on the `relay` surface, naming the chat but never what was said, and
 * readable by the owner alone, like the chats themselves.
 *
 * On a Mac the space's boot installs the audit log's writer ({@link setRelayAuditWriter}): this
 * module names no audit store, and until a writer is installed no row is written, as before the
 * log was set up. Every row stays today's row.
 *
 * Three of them are the relay's own events (spec `space-computer-contract` §5.7, step W14): a new
 * device, and an approvals passkey added or removed. On a computer whose home is another, its
 * entry (step W20) installs {@link computerRelayEvents}: each becomes a `relay_event` record, ids
 * only, acted by the computer itself. So does a run of refusals from the home
 * ({@link recordRelayHomeRefusal}), which its home's own table gives to its admins.
 *
 * Every other relayed action is a person's act, and the computer cannot name the person
 * (Security's C6 ruling): that entry also installs {@link computerRelayActions}, and each becomes a
 * `relay_action` record with no person, readers or words. Its home stamps its own owner, reads
 * who may see it from its own table keyed by the action, and writes its own line. An action that
 * could not be sent stays where it is.
 *
 * @module services/core/session-relay/relay-audit
 */
import { createHash } from 'node:crypto';
import {
  RELAY_ACTION_LINES,
  RELAY_ACTION_NAMES,
  RELAY_ACTION_REASONS,
  type ComputerRecordOf,
  type RelayActionLine,
} from '@dorkos/shared/computer-records';
import type {
  AuditActor,
  AuditChange,
  AuditOperation,
  AuditOutcome,
  AuditSource,
  AuditVisibility,
} from '@dorkos/shared/audit-schemas';
import { logger } from '../../../lib/logger.js';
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

/**
 * One audit row as the relay hands it to its writer: the fields the relay
 * fills, plain data, so this computer-side module names no audit store.
 */
export interface RelayAuditRow {
  action: string;
  operation: AuditOperation;
  outcome: AuditOutcome;
  summary: string;
  error?: string;
  /** Who acted; the writer's own default when absent. */
  actor?: AuditActor;
  source?: AuditSource;
  target?: { type: string; id: string } | null;
  change?: AuditChange[];
  visibility?: AuditVisibility;
  participants?: string[];
}

/** Who the audit log names for a relayed action, and its writer. */
export interface RelayAuditDeps {
  /** The owner of this computer, as the audit log names them. */
  owner: () => AuditActor;
  /** Write one audit entry. */
  recordAudit: (input: RelayAuditRow) => void;
}

/**
 * The space's audit log, as a Mac's startup hands it to the relay (C23b part
 * 2b): who owns this install, DorkOS's own account, and the writer. A computer
 * whose home is another never installs one: its rows go home as records.
 */
export interface RelayAuditWriter extends RelayAuditDeps {
  /** DorkOS's own account, or `undefined` before the log is set up. */
  system: () => AuditActor | undefined;
}

let writer: RelayAuditWriter | undefined;

/**
 * Install the space's audit log for the relay's own rows, or take it back.
 * Until one is installed the relay writes no row, as before the log was set up.
 *
 * @param next - The writer, built on the space's audit trail.
 */
export function setRelayAuditWriter(next: RelayAuditWriter | undefined): void {
  writer = next;
}

/** The installed writer, or `undefined` when none is. */
export function relayAuditWriter(): RelayAuditWriter | undefined {
  return writer;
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
    if (sentRelayEventHome(entry) || sentRelayActionHome(entry)) return;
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

/** One relayed action, as its home reads it: closed lists and ids only (C6). */
type RelayAction = Omit<ComputerRecordOf<'relay_action'>, 'kind' | 'actor' | 'at'>;

/** What the action slot holds: the computer's half, or nothing on a Mac. */
type RelayActionReporter = (action: RelayAction) => boolean;

let actionReporter: RelayActionReporter | undefined;

/**
 * Install the computer's half for every other relayed action (C6), or take it
 * back with `undefined`.
 *
 * @param next - {@link computerRelayActions}'s reporter.
 * @public Staged for W20 (DOR-5292): the computer's entry installs it.
 */
export function setRelayActionReporter(next: RelayActionReporter | undefined): void {
  actionReporter = next;
}

/** Each line's key by its words, so a row's summary is sent as a key, never as text. */
const LINE_OF = new Map<string, RelayActionLine>(
  Object.entries(RELAY_ACTION_LINES).map(([key, line]) => [line, key as RelayActionLine])
);

/** A sha256 in hex. */
const HEX_DIGEST = /^[0-9a-f]{64}$/u;

/** A change row's value, when it is a string. */
function changed(entry: RelayAuditEntry, field: string): string | undefined {
  const after = entry.change?.find((one) => one.field === field)?.after;
  return typeof after === 'string' ? after : undefined;
}

/**
 * A relay row as a `relay_action`: its action, outcome, a line key and ids.
 * No person, no visibility and no words leave: an unknown summary is `other`,
 * an unknown reason is dropped, a passkey's label is only its digest.
 *
 * @param entry - The relay row, as today's writer has it.
 * @returns The action, or `undefined` for an action outside the closed list.
 * @internal Exported for testing.
 */
export function relayActionOf(entry: RelayAuditEntry): RelayAction | undefined {
  const action = RELAY_ACTION_NAMES.find((name) => name === entry.action);
  if (!action) return undefined;
  const reason = RELAY_ACTION_REASONS.find((code) => code === entry.error);
  const decision = changed(entry, 'decision');
  const inputSha256 = changed(entry, 'inputSha256');
  const passkey = changed(entry, 'passkey');
  return {
    action,
    operation: entry.operation,
    outcome: entry.outcome,
    line: LINE_OF.get(entry.summary) ?? 'other',
    ...(reason ? { reason } : {}),
    ...(entry.sessionId ? { sessionRef: idOf(entry.sessionId) } : {}),
    ...(entry.target?.type === 'agent' ? { agentRef: idOf(entry.target.id) } : {}),
    ...(decision === 'approve' || decision === 'deny' ? { decision } : {}),
    ...(inputSha256 && HEX_DIGEST.test(inputSha256) ? { inputSha256 } : {}),
    ...(passkey !== undefined
      ? { passkeyDigest: createHash('sha256').update(passkey).digest('hex') }
      : {}),
  };
}

/**
 * Send one relay row home as a `relay_action`, when the computer's half is
 * installed. A Mac installs none, so every row stays the owner's own, as today.
 *
 * @param entry - The relay row.
 * @returns Whether it went to the home.
 */
function sentRelayActionHome(entry: RelayAuditEntry): boolean {
  if (!actionReporter) return false;
  const action = relayActionOf(entry);
  return action !== undefined && actionReporter(action);
}

/** The relay's actions, declared as this module loads so boot's check sees them (R4). */
const RELAY_ACTIONS = 'relay-actions';
recordProducer(RELAY_ACTIONS, ['relay_action']);

/**
 * The computer's half of the action slot, for its entry to install (W20):
 * each relayed action as a `relay_action` record, acted by the computer itself.
 *
 * @param warn - Where an action that cannot be sent is said.
 * @param now - The computer's clock.
 * @returns The reporter {@link setRelayActionReporter} takes.
 * @public Staged for W20 (DOR-5292): the computer's entry installs it.
 */
export function computerRelayActions(
  warn: NoticeWarn,
  now: () => number = Date.now
): RelayActionReporter {
  const report = recordProducer(RELAY_ACTIONS, ['relay_action']);
  return (action) => {
    try {
      report({
        kind: 'relay_action',
        actor: THIS_COMPUTER,
        at: now(),
        ...action,
      } as ComputerRecordOf<'relay_action'>);
      return true;
    } catch (error) {
      warn('[record-producer] a relayed action could not be recorded', {
        producer: RELAY_ACTIONS,
        action: action.action,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  };
}

/**
 * A run of refusals from the home, as a relay event when the computer's half is
 * installed (its home writes it from its own table), else through the
 * installed writer as DorkOS's own row. Never throws.
 *
 * @param refusal - Which refusal.
 * @param row - Today's row on this computer: its words and who may read it.
 */
export function recordRelayHomeRefusal(
  refusal: 'unrecognised' | 'unproved' | 'duplicate',
  row: { summary: string; visibility: AuditVisibility; participants?: string[] }
): void {
  try {
    if (reporter?.({ action: 'computer_relay.home.refused', refusal })) return;
    const system = writer?.system();
    writer?.recordAudit({
      ...(system ? { actor: system } : {}),
      source: { surface: 'relay' },
      action: 'relay.home.refused',
      operation: 'auth',
      outcome: 'refused',
      error: refusal,
      target: null,
      ...row,
    });
  } catch (error) {
    logger.warn('[SessionRelay] Could not record a refusal from the home', {
      error: (error as Error).name,
    });
  }
}

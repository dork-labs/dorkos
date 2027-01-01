/**
 * Whether a connected-app write reaches people outside the team (DOR-3683).
 *
 * At Full autonomy a turn that read an outsider's words still asks a person before a connector
 * action that reaches people outside the team or cannot be undone. The destructive class also
 * covers actions requiring an exact choice, including moving mail to trash. It is handled by
 * class alone (`destructive-hold-window.ts`). A write is decided here, by its operation and
 * arguments: a sent or replied email reaches other people, as does a new calendar event with
 * invitees or any changed event. Drafts, labels and restoring mail from trash stay in the account.
 *
 * Written as an allowlist: only the writes named below as staying in the account answer no, and
 * a new event answers no only when it names nobody. A changed event always answers yes. Every
 * other write, today's sends and any write a toolkit adds later, answers yes, so a new one asks
 * until someone decides it here.
 *
 * @module services/connectors/execution/reaches-outside
 */
import type { CapabilityPreflightResult } from '../../core/capabilities/index.js';
import type { AuthorizedConnectorExecution } from './authorization-service.js';
import type { Db } from '@dorkos/db';
import { appCallRows } from './app-rows/app-row.js';
import { spendPreflightFor } from '../spending/spend-gate.js';
import { writesBackUnaskedFor } from '../access/writes-back-store.js';

/** Writes that change only the person's own account: drafts, labels, restoring trash, their calendars. */
const STAYS_IN_ACCOUNT: ReadonlySet<string> = new Set([
  'GMAIL_ADD_LABEL_TO_EMAIL',
  'GMAIL_CREATE_EMAIL_DRAFT',
  'GMAIL_CREATE_LABEL',
  'GMAIL_MODIFY_THREAD_LABELS',
  'GMAIL_PATCH_LABEL',
  'GMAIL_UNTRASH_MESSAGE',
  'GMAIL_UNTRASH_THREAD',
  'GMAIL_UPDATE_DRAFT',
  'GMAIL_UPDATE_LABEL',
  'GMAIL_UPDATE_LANGUAGE_SETTINGS',
  'GOOGLECALENDAR_CALENDARS_UPDATE',
  'GOOGLECALENDAR_CALENDAR_LIST_INSERT',
  'GOOGLECALENDAR_CALENDAR_LIST_PATCH',
  'GOOGLECALENDAR_CALENDAR_LIST_UPDATE',
  'GOOGLECALENDAR_CREATE_CALENDAR',
  'GOOGLECALENDAR_DUPLICATE_CALENDAR',
  'GOOGLECALENDAR_PATCH_CALENDAR',
]);

/**
 * New events, which reach people only when they invite someone. Nothing the agent writes can
 * make one answer no while it names a person: an invitee field or an email address anywhere in
 * the arguments counts.
 */
const NEW_EVENT: ReadonlySet<string> = new Set([
  'GOOGLECALENDAR_CREATE_EVENT',
  'GOOGLECALENDAR_EVENTS_IMPORT',
]);

/** An argument naming who an event invites. */
const INVITEE_KEY = /attendee|invitee|guest/i;

/** Something shaped like an email address. */
const EMAIL = /[^\s@<>"'(),;:]+@[^\s@<>"'(),;:]+\.[^\s@<>"'(),;:]+/;

/** Whether a value names anyone: a non-empty string, array or object. */
function namesSomeone(value: unknown): boolean {
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.length > 0;
  if (value !== null && typeof value === 'object') return Object.keys(value).length > 0;
  return false;
}

/** Whether any string in a value, however deep, holds an email address. */
function mentionsAnEmail(value: unknown, depth = 0): boolean {
  if (typeof value === 'string') return EMAIL.test(value);
  if (depth > 8 || value === null || typeof value !== 'object') return false;
  return Object.values(value).some((inner) => mentionsAnEmail(inner, depth + 1));
}

/** Whether a new event invites anyone. */
function invitesSomeone(args: Record<string, unknown>): boolean {
  return (
    Object.entries(args).some(([key, value]) => INVITEE_KEY.test(key) && namesSomeone(value)) ||
    mentionsAnEmail(args)
  );
}

/**
 * Whether one connected-app write reaches people outside the team.
 *
 * @param operationSlug - The provider's operation, e.g. `GMAIL_SEND_EMAIL`.
 * @param args - The validated arguments it runs with.
 * @returns False only for a write that stays in the account; true otherwise.
 */
export function writeReachesOutside(operationSlug: string, args: Record<string, unknown>): boolean {
  const slug = operationSlug.toUpperCase();
  if (STAYS_IN_ACCOUNT.has(slug)) return false;
  if (NEW_EVENT.has(slug)) return invitesSomeone(args);
  // Every other event write counts: a changed event may already have guests the arguments cannot
  // show, and they see the change on their own calendars whether or not Google emails them, so
  // no argument the agent writes (`send_updates: 'none'`, say) can answer no.
  return true;
}

/**
 * The preflight result the registry's gates read, from one authorized connector call: its
 * authority, its card, and whether it reaches people outside or cannot be undone. A read reaches
 * nobody, a destructive action cannot be undone, and a write is decided by what it does.
 *
 * It also carries the action's stored class and whether the person let agents write back to
 * this connection unasked (DOR-4794, `core/prompts/should-ask.ts`). Without the
 * database that choice reads as off, so the write keeps today's ask.
 *
 * @param authorized - The call the authorization service just prepared.
 * @param db - The connector database, to read the person's writes-back choice.
 */
export function preflightResultOf(
  authorized: Pick<
    AuthorizedConnectorExecution,
    | 'authorityBinding'
    | 'serviceAction'
    | 'operation'
    | 'arguments'
    | 'actorKind'
    | 'agentId'
    | 'provider'
  > &
    Partial<Pick<AuthorizedConnectorExecution, 'sessionId'>>,
  db?: Db
): CapabilityPreflightResult {
  const { capabilityClassification, operationSlug } = authorized.operation;
  const outward =
    capabilityClassification !== 'read' &&
    (capabilityClassification === 'destructive' ||
      writeReachesOutside(operationSlug, authorized.arguments));
  // A paid run's answer from the monthly limit (DOR-4204 PR 2): run, ask, or refuse.
  const spend = spendPreflightFor(authorized);
  return {
    ...(spend ? { spend } : {}),
    appRows: appCallRows(authorized, outward),
    authorityBinding: authorized.authorityBinding,
    approvalServiceAction: authorized.serviceAction,
    sameSource: {
      toolkit: authorized.operation.toolkit,
      classification: capabilityClassification,
      // Only a `write` can skip its card, so only a write reads the choice.
      writesBackUnasked:
        capabilityClassification === 'write' && db !== undefined
          ? writesBackUnaskedFor(db, authorized.authorityBinding.approvalScope.connectionId)
          : false,
    },
    outward,
  };
}

/**
 * How a canvas document door answers a refusal (DOR-4979, DOR-5595): the
 * status, the document channel's own refusal code and one fixed sentence for
 * a person, worked out once here for the hand routes still served by hand
 * (`routes/canvas-doc-*.ts`) and for the reads and writes the capability mount
 * serves (`doc-read-capabilities.ts`, `doc-write-capabilities.ts`), so the two
 * doors answer a refusal alike.
 *
 * A problem's `code` follows the HTTP status, and its `detail` is the route's
 * own sentence. The channel has dozens of refusals and the code list holds none
 * of them on purpose: they are one domain's detail, and every one of them is
 * one of a handful of HTTP meanings, told apart by the sentence. Two kinds are
 * the exception, because a reader acts on them and a status alone cannot say
 * them: who is asking, and a route that changed since the person reviewed it.
 *
 * @module services/canvas/doc-channel/doors/doc-refusals
 */
import { z } from 'zod';
import type { ProblemCode } from '@dorkos/shared/problem';
import { INVALID_CURSOR_DETAIL } from '@dorkos/shared/paging';
import type { DocChannelRejectionClass } from '../../../telemetry/doc-channel-metrics.js';
import { DOC_SAVE_REFUSED_BECAUSE } from '@dorkos/shared/file-save/recovery';
import { DocChannelNotFoundError, disclosableRefusalReason } from '../authorization.js';

/** One refusal, as a document door decided it. */
export interface DocRefusal {
  /** The HTTP status, 400 to 599. */
  status: number;
  /** The document channel's own refusal code, in any case; omitted for a fault. */
  refusal?: string;
  /** One sentence for a person. Never a path, a payload or authority evidence. */
  detail: string;
  /** How long to wait, for a refusal that clears with time. */
  retryAfterMs?: number;
}

/** The problem code for each status the document channel refuses with. */
const CODE_BY_STATUS: Readonly<Record<number, ProblemCode>> = {
  400: 'invalid_request',
  401: 'unauthenticated',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  412: 'precondition_failed',
  413: 'request_too_large',
  // The app the document runs refused the event: it was read, and did not pass.
  422: 'invalid_request',
  429: 'rate_limited',
  503: 'temporarily_unavailable',
};

/**
 * Refusals that keep their own code whatever the status: who is asking, and
 * what the person reviewed changing under them (the app reviews it again).
 */
const CODE_BY_REFUSAL: Readonly<Record<string, ProblemCode>> = {
  AGENT_IDENTITY_UNVERIFIED: 'agent_identity_unverified',
  // The app asks the person's password once and sends the change again (DOR-3330).
  PERSON_SESSION_REQUIRED: 'person_session_required',
  PERSON_REQUIRED: 'person_only',
  OPERATOR_COOKIE_REQUIRED: 'person_only',
  AGENT_CANNOT_DECIDE: 'person_only',
  REQUESTER_CANNOT_DECIDE: 'person_only',
  ROUTE_CHANGED: 'precondition_failed',
  GRANT_BINDING_CHANGED: 'precondition_failed',
  DECLARATION_HASH_MISMATCH: 'precondition_failed',
  MANIFEST_CHANGED: 'precondition_failed',
};

/**
 * The problem code a refusal answers with. A status the table does not hold
 * (a `507` storage failure, a `500`) is an `internal_error` carrying its own
 * status. A refusal that something changed since the person reviewed it
 * answers `precondition_failed` (`412`), whatever status the channel gave.
 *
 * @param refusal - What was refused, and why.
 */
export function docProblemCode(refusal: DocRefusal): ProblemCode {
  const named = refusal.refusal?.toUpperCase();
  return (
    (named !== undefined ? CODE_BY_REFUSAL[named] : undefined) ??
    CODE_BY_STATUS[refusal.status] ??
    'internal_error'
  );
}

/** A refusal's status, when it carries a valid one. */
function statusOf(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' && status >= 400 && status <= 599 ? status : undefined;
}

/** A refusal's own code, when it carries one. */
function codeOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

/** The document events' sentence for each status (`/events`, `/channel`). */
const EVENT_MESSAGES: Readonly<Record<number, string>> = {
  400: 'The document event or query is not valid.',
  401: 'Sign in or use a valid agent token.',
  403: 'You cannot use this document.',
  404: 'The document is not available.',
  409: 'The document changed. Refresh it before trying again.',
  413: 'The document event is too large.',
  422: 'The app does not accept this event.',
  429: 'The document has too many pending events. Try again later.',
  503: 'Document events are not available yet.',
  507: 'The document event could not be saved.',
};

/**
 * A document event route's refusal: the events write, the channel read and an
 * event's receipt.
 *
 * @param error - What the route or the channel threw.
 */
export function eventRefusal(error: unknown): DocRefusal {
  const code = codeOf(error);
  const knownStatus =
    code === 'AGENT_IDENTITY_UNVERIFIED' ? 401 : code === 'INVALID_APP_MANIFEST' ? 422 : 500;
  const status = statusOf(error) ?? knownStatus;
  const retryAfterSeconds = (error as { retryAfterSeconds?: unknown } | null)?.retryAfterSeconds;
  return {
    status,
    refusal: code ?? 'DOC_CHANNEL_FAILED',
    detail: EVENT_MESSAGES[status] ?? 'The document request could not be completed.',
    ...(status === 429 && typeof retryAfterSeconds === 'number'
      ? { retryAfterMs: retryAfterSeconds * 1000 }
      : {}),
  };
}

/**
 * The class a document metric files a refused answer under.
 *
 * @param status - The refusal's status.
 */
export function refusalClass(status: number): DocChannelRejectionClass {
  if (status === 400) return 'invalid';
  if (status === 413) return 'too_large';
  if ([401, 403, 404].includes(status)) return 'authority';
  if (status === 409) return 'conflict';
  if (status === 422) return 'manifest';
  if (status === 429) return 'rate_backlog';
  if (status === 507) return 'storage';
  if (status === 503) return 'unavailable';
  return 'other';
}

/** One honest sentence per route-control refusal code; a code not listed falls back by status. */
const ROUTE_CODE_MESSAGES: Readonly<Record<string, string>> = {
  INVALID_DOC_ROUTE_REQUEST: 'The route request is not valid.',
  PERSON_REQUIRED: 'Only a person in DorkOS can change document routes.',
  ROUTE_UNDECLARED: 'This document does not declare that route.',
  ROUTE_CHANGED: 'The route changed since you reviewed it. Review it again.',
  ROUTE_ALREADY_ON: 'This route is already on.',
  ROUTE_ALREADY_GRANTED: 'This route is already on.',
  GRANT_BINDING_CHANGED: 'The route changed while it was being allowed. Review it again.',
  DECLARATION_HASH_MISMATCH: 'The document’s routes changed. Review it again.',
  MANIFEST_CHANGED: 'The document’s app changed. Review it again.',
  GRANT_EXPIRED: 'That end time has already passed. Pick a later one.',
  TARGET_UNAVAILABLE: 'The agent for this route is not available.',
  TARGET_IDENTITY_MISMATCH: 'The agent for this route is not available.',
  TARGET_SCOPE_MISMATCH: 'The agent for this route is not available.',
  ROOM_ROUTE_UNAVAILABLE: 'This room cannot take document events right now.',
  ORIGIN_AUTHORITY_LOST: 'The agent that opened this document is not available.',
  APPROVAL_NOT_RECORDED: 'The approval could not be recorded. Nothing was allowed.',
  LOCAL_SOURCE_UNAVAILABLE: 'The document’s source folder is not available.',
  CANVAS_DOCUMENT_NOT_FOUND: 'The document is not available.',
  DOC_CHANNEL_UNAVAILABLE: 'Document routes are not available yet.',
};
const ROUTE_STATUS_MESSAGES: Readonly<Record<number, string>> = {
  400: 'The route request is not valid.',
  401: 'Sign in to change document routes.',
  403: 'This route cannot be changed right now.',
  404: 'The document or route is not available.',
  409: 'The route changed. Review it again.',
  422: 'The app does not accept this route.',
  503: 'Document routes are not available yet.',
};

/**
 * A route-control refusal (`/routes`): a request that is not valid is its own
 * code, an agent token that does not verify is `401`.
 *
 * @param error - What the route or the controls threw.
 */
export function routeControlRefusal(error: unknown): DocRefusal {
  let status = statusOf(error) ?? 500;
  let code = codeOf(error) ?? 'DOC_ROUTE_FAILED';
  if (error instanceof z.ZodError) {
    status = 400;
    code = 'INVALID_DOC_ROUTE_REQUEST';
  } else if (code === 'AGENT_IDENTITY_UNVERIFIED') status = 401;
  else if (code === 'INVALID_APP_MANIFEST') status = 422;
  const detail =
    ROUTE_CODE_MESSAGES[code] ??
    ROUTE_STATUS_MESSAGES[status] ??
    'The route request could not be completed.';
  return { status, refusal: code, detail };
}

/** One honest sentence per work-review refusal code; a code not listed falls back by status. */
const WORK_CODE_MESSAGES: Readonly<Record<string, string>> = {
  INVALID_DOC_WORK_REQUEST: 'The request is not valid.',
  PERSON_REQUIRED: 'Only a person in DorkOS can run or clear document work.',
  WORK_NOT_FOUND: 'That work is not on this document.',
  WORK_NOT_REVIEWABLE: 'That work is not waiting on review.',
  WORK_ALREADY_REVIEWED: 'That work was already run again or cleared.',
  WORK_STILL_RUNNING: 'This work may still be running. Try again once it stops.',
  CONFIRM_REPEAT_REQUIRED: 'This may already have run. Confirm before running it again.',
  GRANT_REQUIRED: 'This route is off. Allow it before running the work again.',
  ROUTE_CHANGED: 'The route changed. It no longer takes this work.',
  INPUTS_GONE: 'Some of this work’s events are no longer kept.',
  ROUTE_BUSY: 'Newer work is waiting on this route, so this can’t run again now.',
  GRANT_REVOKED: 'This route is off. Allow it before running the work again.',
  GRANT_EXPIRED: 'This route’s approval ended. Allow it again first.',
  MANIFEST_CHANGED: 'The document’s app changed. Allow the route again first.',
  CANVAS_DOCUMENT_NOT_FOUND: 'The document is not available.',
  DOC_CHANNEL_UNAVAILABLE: 'Document work is not available yet.',
};
const WORK_STATUS_MESSAGES: Readonly<Record<number, string>> = {
  400: 'The request is not valid.',
  401: 'Sign in to review document work.',
  403: 'This work cannot be changed right now.',
  404: 'The document or work is not available.',
  409: 'The work changed. Refresh and try again.',
  503: 'Document work is not available yet.',
};

/**
 * A work-review refusal (`/work`): a request that is not valid is its own
 * code, an agent token that does not verify is `401`.
 *
 * @param error - What the route or the review threw.
 */
export function workRefusal(error: unknown): DocRefusal {
  let status = statusOf(error) ?? 500;
  let code = codeOf(error) ?? 'DOC_WORK_FAILED';
  if (error instanceof z.ZodError) {
    status = 400;
    code = 'INVALID_DOC_WORK_REQUEST';
  } else if (code === 'AGENT_IDENTITY_UNVERIFIED') status = 401;
  const detail =
    WORK_CODE_MESSAGES[code] ??
    WORK_STATUS_MESSAGES[status] ??
    'The request could not be completed.';
  return { status, refusal: code, detail };
}

/** The file-save evidence routes' own sentences (`/file-saves`). */
const FILE_SAVE_SENTENCES = {
  invalid: 'That save recovery request isn’t valid.',
  missing: 'The document save evidence is not available.',
  unavailable: 'Save evidence isn’t available right now. Try again soon.',
  needsSession: 'Enter your password to confirm it’s you, then try again.',
} as const;

/**
 * A file-save evidence refusal: a request that is not valid, a write with no
 * person session, a check that refused (with, for a 404, the sentence naming
 * which one when the owner may know, DOR-4442), and anything else as not
 * available right now. Never a path.
 *
 * @param error - What the route or the writer threw; `undefined` when no writer is wired.
 */
export function fileSaveRefusal(error: unknown): DocRefusal {
  if (error instanceof z.ZodError) return { status: 400, detail: FILE_SAVE_SENTENCES.invalid };
  if (codeOf(error) === 'PERSON_SESSION_REQUIRED')
    return {
      status: 401,
      refusal: 'PERSON_SESSION_REQUIRED',
      detail: FILE_SAVE_SENTENCES.needsSession,
    };
  if (error instanceof DocChannelNotFoundError) {
    const reason = disclosableRefusalReason(error);
    return {
      status: 404,
      detail: reason ? DOC_SAVE_REFUSED_BECAUSE[reason] : FILE_SAVE_SENTENCES.missing,
    };
  }
  return { status: 503, detail: FILE_SAVE_SENTENCES.unavailable };
}

/**
 * Every sentence a document door may answer a refusal with: the only ones the
 * mount sends for the document doors (`doc-read-capabilities.ts`, `doc-write-capabilities.ts`).
 */
export const DOC_REFUSAL_SENTENCES: readonly string[] = [
  ...new Set([
    ...Object.values(EVENT_MESSAGES),
    'The document request could not be completed.',
    ...Object.values(ROUTE_CODE_MESSAGES),
    ...Object.values(ROUTE_STATUS_MESSAGES),
    'The route request could not be completed.',
    ...Object.values(WORK_CODE_MESSAGES),
    ...Object.values(WORK_STATUS_MESSAGES),
    'The request could not be completed.',
    ...Object.values(FILE_SAVE_SENTENCES),
    ...Object.values(DOC_SAVE_REFUSED_BECAUSE),
    INVALID_CURSOR_DETAIL,
  ]),
];

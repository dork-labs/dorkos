/**
 * The canvas document doors' refusals as the mount answers them (DOR-5595):
 * one tool code per problem code and status a document route answers with,
 * each sending only the fixed sentences the hand routes send
 * (`doc-refusals.ts`), so a moved read or write refuses exactly as its hand route did.
 *
 * @module services/canvas/doc-channel/doors/doc-read-refusals
 */
import type { ProblemCode } from '@dorkos/shared/problem';
import type { ProblemStatus } from '@dorkos/http-kit';
import { CapabilityToolError } from '../../../core/capabilities/capability-definition.js';
import { DOC_REFUSAL_SENTENCES, docProblemCode, type DocRefusal } from './doc-refusals.js';

/** One refusal: its problem code, its status and its first sentence. */
interface DocToolRefusal {
  readonly code: ProblemCode;
  readonly detail: string;
  readonly alsoSays: readonly string[];
  readonly status?: ProblemStatus;
  readonly retries?: true;
}

/** Each document refusal's problem code and status, by tool code. */
const REFUSALS: Readonly<Record<string, [ProblemCode, ProblemStatus | undefined, string]>> = {
  CANVAS_DOC_INVALID_REQUEST: ['invalid_request', 400, 'The document event or query is not valid.'],
  CANVAS_DOC_UNAUTHENTICATED: ['unauthenticated', 401, 'Sign in or use a valid agent token.'],
  CANVAS_DOC_AGENT_UNVERIFIED: [
    'agent_identity_unverified',
    401,
    'Sign in or use a valid agent token.',
  ],
  CANVAS_DOC_SESSION_REQUIRED: [
    'person_session_required',
    401,
    'Enter your password to confirm it’s you, then try again.',
  ],
  CANVAS_DOC_FORBIDDEN: ['forbidden', 403, 'You cannot use this document.'],
  CANVAS_DOC_PERSON_ONLY: [
    'person_only',
    403,
    'Only a person in DorkOS can change document routes.',
  ],
  CANVAS_DOC_NOT_FOUND: ['not_found', 404, 'The document is not available.'],
  CANVAS_DOC_CONFLICT: ['conflict', 409, 'The document changed. Refresh it before trying again.'],
  CANVAS_DOC_CHANGED: ['precondition_failed', undefined, 'The route changed. Review it again.'],
  CANVAS_DOC_TOO_LARGE: ['request_too_large', 413, 'The document event is too large.'],
  CANVAS_DOC_APP_REFUSED: ['invalid_request', 422, 'The app does not accept this event.'],
  CANVAS_DOC_BUSY: [
    'rate_limited',
    429,
    'The document has too many pending events. Try again later.',
  ],
  CANVAS_DOC_UNAVAILABLE: [
    'temporarily_unavailable',
    503,
    'Document events are not available yet.',
  ],
  CANVAS_DOC_FAILED: ['internal_error', 500, 'The document request could not be completed.'],
  CANVAS_DOC_NOT_SAVED: ['internal_error', 507, 'The document event could not be saved.'],
};

/**
 * The document doors' tool codes, each with the hand routes' problem code,
 * status and sentences, spread into the mount's table
 * (`routes/capability-refusals.ts`).
 */
export const CANVAS_DOC_TOOL_REFUSALS: Readonly<Record<string, DocToolRefusal>> =
  Object.fromEntries(
    Object.entries(REFUSALS).map(([tool, [code, status, detail]]) => [
      tool,
      {
        code,
        detail,
        alsoSays: DOC_REFUSAL_SENTENCES,
        ...(status ? { status } : {}),
        // A full document says how long to wait, when it knows.
        ...(code === 'rate_limited' ? { retries: true as const } : {}),
      },
    ])
  );

/** The tool code for each problem code and status a document route answers with. */
const TOOL_BY_ANSWER: ReadonlyMap<string, string> = new Map(
  Object.entries(REFUSALS).map(([tool, [code, status]]) => [`${code}:${status ?? ''}`, tool])
);

/**
 * A document route's refusal, as the mount answers it: the same problem code,
 * status and sentence. A refusal no document route answers with is the
 * channel's own fault.
 *
 * @param refusal - The hand route's words for it (`doc-refusals.ts`).
 */
export function docToolError(refusal: DocRefusal): CapabilityToolError {
  const code = docProblemCode(refusal);
  const status = code === 'precondition_failed' ? '' : refusal.status;
  const tool = TOOL_BY_ANSWER.get(`${code}:${status}`) ?? 'CANVAS_DOC_FAILED';
  return new CapabilityToolError({
    code: tool,
    error: refusal.detail,
    ...(refusal.retryAfterMs === undefined ? {} : { retryAfterMs: refusal.retryAfterMs }),
  });
}

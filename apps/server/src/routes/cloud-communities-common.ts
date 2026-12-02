/** Shared HTTP answers and owner wording for hosted-space routes. */
import type { IncomingMessage } from 'node:http';
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import type { Context } from 'hono';
import { problem } from '@dorkos/http-kit';
import type { ProblemCode } from '@dorkos/shared/problem';
import { noRoomSentence } from '@dorkos/shared/move-sizes';
import type { ApiEnv } from '../http/api-chain.js';
import type { AccountOwnerWording } from './cloud-owner-bar.js';
import { problemOf } from '../services/core/cloud/v1-client.js';
import { StagingError } from '../services/core/cloud/community-move-upload.js';
import {
  SPACE_UNREACHABLE,
  spaceWriteRefusal,
} from '../services/core/cloud/cloud-write-refusals.js';
import { logger, logError } from '../lib/logger.js';

/**
 * What moving a space says when it refuses a caller that is not the person who
 * owns this install: a move acts as the DorkOS account, so each move write runs
 * the owner bar before anything else. Starting, keeping and reopening a space
 * and its claim link are account doors on the capability mount
 * (`services/core/cloud/cloud-account-capabilities.ts`).
 */
export const OWNER_ONLY = {
  move: {
    personOnly: 'Only you can move a space to your DorkOS account, from the DorkOS app.',
    action: 'move a space to the DorkOS account',
  },
} as const satisfies Record<string, AccountOwnerWording>;

/**
 * What a person reads when they start again with the same file and name as a
 * move that was already cancelled (the start that cancelled it said why).
 */
export const MOVE_ALREADY_CANCELLED =
  'That move was already cancelled. Press Start moving to begin a new one.';

/**
 * The size a request declared in its `Content-Length`, or `null` when it
 * declared none (a chunked body) or one that is not a size.
 *
 * @param req - The incoming request.
 */
export function declaredLength(req: IncomingMessage): number | null {
  const header = req.headers['content-length'];
  if (header === undefined || !/^\d+$/.test(header)) return null;
  const bytes = Number(header);
  return Number.isSafeInteger(bytes) ? bytes : null;
}

/** Why an export could not be staged: its problem code and fixed sentence. */
export interface StagingRefusal {
  /** The problem code. */
  code: ProblemCode;
  /** What the person reads. */
  detail: string;
  /** Sizes a client may show beside it, in bytes: never in the sentence. */
  extensions?: { neededBytes: number; freeBytes: number };
}

/**
 * Why an export could not be staged, in words a person can act on, with the
 * code that fits it.
 *
 * @param error - The refusal.
 */
export function stagingRefusal(error: StagingError): StagingRefusal {
  switch (error.reason) {
    case 'empty':
      return {
        code: 'invalid_request',
        detail: 'That file is empty. Choose the export you saved.',
      };
    case 'size_unknown':
      return {
        code: 'length_required',
        detail: 'The file arrived without its size. Send it from this computer.',
      };
    case 'no_room':
      return {
        code: 'disk_full',
        detail: 'This computer needs more free space to hold the export.',
        extensions: error.space ?? { neededBytes: 0, freeBytes: 0 },
      };
    case 'space_unknown':
      return {
        code: 'disk_space_unknown',
        detail: 'This disk can’t report its free space. Keep DorkOS’s data on a local disk.',
      };
    case 'size_mismatch':
      return { code: 'invalid_request', detail: 'The file didn’t arrive whole. Try again.' };
  }
}

/**
 * What the room check (`GET /moves/room`, a 200 answer, not an error) tells the
 * person before a byte is sent: the refusal's sentence, with the sizes when
 * there is no room.
 *
 * @param error - The refusal.
 */
export function roomCheckMessage(error: StagingError): string {
  if (error.reason !== 'no_room' || !error.space) return stagingRefusal(error).detail;
  return noRoomSentence(error.space.neededBytes, error.space.freeBytes);
}

/**
 * Answer an export that could not be staged, as a problem document.
 *
 * @param c - The request's context.
 * @param error - The refusal.
 */
export function stagingProblem(c: Context, error: StagingError): Response {
  const { code, detail, extensions } = stagingRefusal(error);
  return problem(c, code, { detail, ...(extensions === undefined ? {} : { extensions }) });
}

/**
 * Answer a failed write in words a person can act on, with HTTP 200
 * (`spaceWriteRefusal`).
 *
 * @param c - The request's context.
 * @param error - What the write rejected with.
 * @param what - What was being done, for the log line.
 */
export function writeFailed(c: Context<ApiEnv>, error: unknown, what: string) {
  return c.json(spaceWriteRefusal(error, what));
}

/**
 * Answer a failed read with a `502 upstream_unavailable` and nothing from the service.
 *
 * @param c - The request's context.
 * @param error - What the read rejected with.
 * @param what - What was being read, for the log line.
 */
export function readFailed(c: Context<ApiEnv>, error: unknown, what: string) {
  const cause = problemOf(error);
  logger.warn(`[Cloud] Could not read ${what}`, {
    ...logError(error),
    code: cause?.code,
    status: cause?.status,
  });
  return problem(c, 'upstream_unavailable', { detail: SPACE_UNREACHABLE });
}

/**
 * What a handler returns when nobody is left to answer (the browser went
 * away): the marker that tells the Node adapter the response is not Hono's to
 * send, as an Express handler that never answered.
 */
export function nobodyToAnswer(): Response {
  return new Response(null, { headers: RESPONSE_ALREADY_SENT.headers });
}

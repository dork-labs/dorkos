/**
 * How a program's claim doors refuse (DOR-5463): each a tool code, and the
 * problem code and fixed sentence the HTTP doors answer with
 * (`routes/capability-refusals.ts`). No sentence names who holds an item: never
 * a chat, a program's name or its key's id. A held claim is a meaning of its
 * own, so it carries a code of its own (`claim_held`). Releasing someone
 * else's claim is the shared `NOT_YOURS` every door uses (`403 forbidden`,
 * "That belongs to someone else."): one meaning, one code.
 *
 * @module services/conversations/claims/program-claim-refusals
 */
import type { ProblemCode } from '@dorkos/shared/problem';

import { CapabilityToolError } from '../../core/capabilities/capability-definition.js';

/** The sentences, each a fixed string. */
export const PROGRAM_CLAIM_SENTENCES = {
  held: 'Held by someone else.',
  notClaimed: 'Nothing you hold has that ref.',
  notYours: 'That belongs to someone else.',
} as const;

/** One refusal: its problem code and its fixed sentence. */
export interface ProgramClaimToolRefusal {
  /** The problem code. */
  readonly code: ProblemCode;
  /** The sentence sent for this refusal. */
  readonly detail: string;
}

/** The program claim doors' entries in the refusal table, keyed by tool code. */
export const PROGRAM_CLAIM_TOOL_REFUSALS: Readonly<Record<string, ProgramClaimToolRefusal>> = {
  CLAIM_HELD: { code: 'claim_held', detail: PROGRAM_CLAIM_SENTENCES.held },
  PROGRAM_CLAIM_NOT_FOUND: { code: 'not_found', detail: PROGRAM_CLAIM_SENTENCES.notClaimed },
};

/** Another of the owner's programs holds the item. Names no one. */
export function claimHeld(): CapabilityToolError {
  return new CapabilityToolError({ code: 'CLAIM_HELD', error: PROGRAM_CLAIM_SENTENCES.held });
}

/** The program holds no claim on the item, and nobody else does either. */
export function programClaimNotFound(): CapabilityToolError {
  return new CapabilityToolError({
    code: 'PROGRAM_CLAIM_NOT_FOUND',
    error: PROGRAM_CLAIM_SENTENCES.notClaimed,
  });
}

/** Someone else holds the item: a chat, another owner's program, or another of this owner's. */
export function notYours(): CapabilityToolError {
  return new CapabilityToolError({
    code: 'NOT_YOURS',
    error: PROGRAM_CLAIM_SENTENCES.notYours,
  });
}

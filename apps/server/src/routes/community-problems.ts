/**
 * The problem documents the space connection routes share (DOR-4979): who may
 * use a stored connection, and how a connection's failure reads
 * (`services/communities/doors/connection-problem.ts`), as responses.
 *
 * @module routes/community-problems
 */
import type { Context } from 'hono';
import { sendProblem } from '@dorkos/http-kit';
import type { ApiEnv } from '../http/api-chain.js';
import { honoRequestFacts } from '../http/request-facts.js';
import {
  connectionNotFoundProblem,
  connectionProblem,
} from '../services/communities/doors/connection-problem.js';
import { assessSpaceOwner } from './space-owner-bar.js';

/**
 * The `404 not_found` for a connection ref that is not path-safe or names no
 * connection.
 *
 * @param c - The request's context.
 */
export function connectionNotFound(c: Context): Response {
  return sendProblem(c, connectionNotFoundProblem());
}

/**
 * Resolve the only local human allowed to use a stored community connection
 * (`space-owner-bar.ts`).
 *
 * @param c - The request's context.
 * @returns The owner's author id, or the refusal to answer with.
 */
export function resolveCommunityOwner(c: Context<ApiEnv>): string | Response {
  const outcome = assessSpaceOwner(honoRequestFacts(c));
  return outcome.ok ? outcome.owner : sendProblem(c, outcome.problem);
}

/**
 * Answer a connection route's failure: a pairing refusal in its own code, an
 * address that is not one, or the space being out of reach.
 *
 * @param c - The request's context.
 * @param error - What was thrown.
 */
export function connectionFailure(c: Context, error: unknown): Response {
  return sendProblem(c, connectionProblem(error));
}

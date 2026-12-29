/**
 * The problem documents the routes about a space still served by hand share
 * (DOR-4979): who may use a stored connection, and a connection that isn't there.
 *
 * @module routes/community-problems
 */
import type { Context } from 'hono';
import { sendProblem } from '@dorkos/http-kit';
import type { ApiEnv } from '../http/api-chain.js';
import { honoRequestFacts } from '../http/request-facts.js';
import { connectionNotFoundProblem } from '../services/communities/doors/connection-problem.js';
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

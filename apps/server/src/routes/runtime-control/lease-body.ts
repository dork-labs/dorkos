/** Body rules only for settling an existing lease. Preparation takes an ordinary prompt. */
import {
  jsonBodyParser,
  problem,
  problemBody,
  readJsonBody,
  type BodyRule,
} from '@dorkos/http-kit';
import type { MiddlewareHandler } from 'hono';
import type { ApiEnv } from '../../http/api-chain.js';

/** Apply the smaller limit to the original body, before parsing loses its wire size. */
export const leaseBodyRule: BodyRule = {
  matches: (method, path) =>
    method === 'POST' &&
    /^\/api\/runtime-control\/starts\/[^/]+\/(?:status|releases|cancellations)\/?$/i.test(path),
  parse: jsonBodyParser(8192),
  // Parser errors can include part of a body. Answer locally, without sending it to logs.
  answerFailure: (error) =>
    (error as { type?: unknown }).type === 'entity.too.large'
      ? { status: 413, body: problemBody('request_too_large') }
      : { status: 400, body: problemBody('malformed_request') },
};

/** Run after normal admission and before the capability dispatcher merges path parameters. */
export const leasePathOnly: MiddlewareHandler<ApiEnv> = async (c, next) => {
  if (leaseBodyRule.matches(c.req.method, c.req.path)) {
    const body = readJsonBody(c);
    if (body && typeof body === 'object' && Object.hasOwn(body, 'leaseId')) {
      return problem(c, 'invalid_request');
    }
  }
  await next();
};

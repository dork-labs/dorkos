/**
 * OpenAPI for the vendor login route (DOR-3245). The person's Claude sign-in
 * list is capabilities the mount serves and documents (DOR-4978).
 *
 * @module services/health/account-signin-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { problemResponse } from '../core/openapi/problem-openapi.js';

const identity = z.object({
  state: z.enum([
    'unreadable',
    'unconfirmed',
    'changed',
    'blocked',
    'confirmed',
    'grandfathered',
    'never-use',
  ]),
  email: z.string().optional(),
  previousEmail: z.string().optional(),
  orgChanged: z.boolean().optional(),
});
const error = problemResponse('The request is refused');

/**
 * The vendor login route. The sign-in list itself is capabilities the mount serves
 * (`services/core/runtime-doors/signin-capabilities.ts`, DOR-4978).
 */
export function registerAccountSigninOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'post',
    path: '/api/runtimes/{type}/login',
    tags: ['Runtimes'],
    summary: 'Start a vendor sign-in',
    description:
      'The owner at this computer only: the vendor sign-in opens a browser here. Claude takes a registered accountId or a sessionId bound to a registered account; paths and unknown accounts are refused, and the default is never substituted. A Claude sign-in completed here is confirmed in the same step and returned as a masked identity. Codex accepts no accountId.',
    request: {
      params: z.object({ type: z.enum(['claude-code', 'codex']) }),
      body: {
        content: {
          'application/json': {
            schema: z
              .object({ accountId: z.string().optional(), sessionId: z.string().optional() })
              .strict(),
          },
        },
      },
    },
    responses: {
      200: {
        description: 'Login result',
        content: {
          'application/json': {
            schema: z.object({
              ok: z.boolean(),
              error: z.string().optional(),
              identity: identity.optional(),
            }),
          },
        },
      },
      400: error,
      403: error,
    },
  });
}

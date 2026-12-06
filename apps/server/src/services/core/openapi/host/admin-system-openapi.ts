/**
 * The host's own lifecycle and load routes, in the internal part of the API
 * document: reset and restart (`/api/admin`, `routes/admin.ts`), the load
 * gate's waiting line (`routes/system-load-gate.ts`) and going on without the
 * shell check (`routes/system-shell-check.ts`). These entries describe what the
 * routes answer; they validate nothing.
 *
 * @module services/core/openapi/host/admin-system-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { LoadGateJobIdSchema, LoadGateWaitingLineSchema } from '@dorkos/shared/load-gate-queue';
import { problemResponse } from '../problem-openapi.js';

/** Said on every admin route: each ends this process. */
const ADMIN =
  'Ends this server process and starts it again. A device on your network is refused ' +
  '(`not_from_network`). When the desktop app runs this server, every route here answers 409 ' +
  'instead, and the app’s own window does it through the desktop shell. ';

/** The admin refusals every route here shares. */
const adminRefusals = {
  409: problemResponse(
    '`managed_by_desktop`: the desktop app runs this server, so do it in the app'
  ),
  429: problemResponse('`rate_limited`: too many admin requests; try again later'),
};

/** Said on every `/api/system` route here: a person's route, at this computer only. */
const PERSON_HERE =
  'Only a person at this computer: an agent, an approval token, a program credential or ' +
  'another site is refused, and so is any other computer or device. There is no MCP tool ' +
  'for it. ';

const personRefusal = problemResponse(
  '`person_only` (not a person), or `operator_only` (not at this computer)'
);

const WaitingLineSchema = LoadGateWaitingLineSchema.openapi('LoadGateWaitingLine');

/** Reset and restart. */
function registerAdminOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'post',
    path: '/api/admin/reset-tokens',
    operationId: 'admin.createResetToken',
    tags: ['Admin'],
    summary: 'Get a one-time token to reset DorkOS',
    description:
      'Mints the single-use token `POST /api/admin/resets` needs. It changes and deletes ' +
      'nothing. Only the owner, in the app, at this computer. Limited to 10 in 5 minutes, ' +
      'counted apart from resets and restarts. A device on your network is refused ' +
      '(`not_from_network`).',
    responses: {
      200: {
        description: 'The token. Spend it at once: it expires within minutes',
        content: {
          'application/json': { schema: z.object({ token: z.string() }).strict() },
        },
      },
      403: problemResponse(
        '`operator_only` (not the owner in the app at this computer), or `not_from_network`'
      ),
      ...adminRefusals,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/admin/resets',
    operationId: 'admin.createReset',
    tags: ['Admin'],
    summary: 'Reset DorkOS: delete all its data and restart',
    description:
      ADMIN +
      'Deletes the whole data folder, sign-ins and keys included, after the answer is sent. ' +
      'Only the owner, in the app, at this computer, with a live token from ' +
      '`POST /api/admin/reset-tokens`. Resets and restarts share 3 requests in 5 minutes; a ' +
      'refusal for want of a token is not counted.',
    request: {
      body: {
        required: true,
        content: {
          'application/json': {
            schema: z.object({
              confirm: z.literal('reset'),
              token: z.string().describe('A token from `POST /api/admin/reset-tokens`.'),
            }),
          },
        },
      },
    },
    responses: {
      200: {
        description: 'The reset has begun; the server restarts',
        content: { 'application/json': { schema: z.object({ message: z.string() }) } },
      },
      400: problemResponse(
        '`invalid_request`: `confirm` is not `"reset"`; or `malformed_request`: the body could ' +
          'not be read'
      ),
      403: problemResponse(
        '`operator_only` (not the owner in the app at this computer), `forbidden` (the token ' +
          'is missing, wrong, expired or spent; nothing was deleted), or `not_from_network`'
      ),
      ...adminRefusals,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/admin/restart',
    operationId: 'admin.restart',
    tags: ['Admin'],
    summary: 'Restart the DorkOS server',
    description: ADMIN + 'Shares 3 requests in 5 minutes with resets. Deletes nothing.',
    responses: {
      200: {
        description: 'The restart has begun',
        content: { 'application/json': { schema: z.object({ message: z.string() }) } },
      },
      403: problemResponse('`not_from_network`: a device on your network'),
      ...adminRefusals,
    },
  });
}

/** The load gate's waiting line and going on without the shell check. */
function registerSystemOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/system/load-gate/waiting',
    tags: ['System'],
    summary: 'Read the heavy jobs waiting for this computer',
    description:
      PERSON_HERE +
      'The heavy shell jobs waiting for the computer to be less busy, first in line first. A ' +
      'job is named by its program only, never its arguments.',
    responses: {
      200: {
        description: 'The waiting line',
        content: { 'application/json': { schema: WaitingLineSchema } },
      },
      403: personRefusal,
    },
  });

  const actions = [
    [
      'let-through',
      'system.letThroughLoadGateJob',
      'Let a waiting heavy job run now',
      'Runs it on its next check, past the load limit.',
    ],
    [
      'urgent',
      'system.markLoadGateJobUrgent',
      'Mark a waiting heavy job urgent',
      'Moves it ahead of every normal job.',
    ],
    [
      'front',
      'system.moveLoadGateJobToFront',
      'Move a waiting heavy job to the front',
      'Puts it first, ahead of urgent jobs too.',
    ],
  ] as const;
  for (const [action, operationId, summary, what] of actions) {
    registry.registerPath({
      method: 'post',
      path: `/api/system/load-gate/jobs/{jobId}/${action}`,
      operationId,
      tags: ['System'],
      summary,
      description:
        PERSON_HERE + what + ' The action is written to the audit trail. Answers the new line.',
      request: {
        params: z.object({ jobId: LoadGateJobIdSchema.describe('A waiting job’s id.') }),
      },
      responses: {
        200: {
          description: 'Done. The waiting line after it',
          content: { 'application/json': { schema: WaitingLineSchema } },
        },
        400: problemResponse('`invalid_request`: not a waiting job’s id'),
        403: personRefusal,
        404: problemResponse('`not_found`: the job is not waiting anymore'),
        503: problemResponse('`temporarily_unavailable`: the waiting jobs could not be reached'),
      },
    });
  }

  registry.registerPath({
    method: 'post',
    path: '/api/system/shell-check/continue',
    operationId: 'system.continueWithoutShellCheck',
    tags: ['System'],
    summary: 'Go on without the shell check until restart',
    description:
      PERSON_HERE +
      'Agents’ shell commands run at Full without DorkOS’s protected-files check until the ' +
      'next restart. Refused unless the check is down and a restart was already tried. The ' +
      'choice is written to the audit trail.',
    responses: {
      200: {
        description: 'Done. The check’s state after it',
        content: {
          'application/json': {
            schema: z.object({
              down: z.boolean().describe('The check can’t start.'),
              full: z.boolean().describe('Whether the command that found it down ran at Full.'),
              canContinue: z.boolean().describe('A restart was tried and it is still down.'),
              continuing: z.boolean().describe('A person chose to go on without it.'),
            }),
          },
        },
      },
      403: personRefusal,
      409: problemResponse('`conflict`: the check is not down, or a restart has not been tried'),
    },
  });
}

/**
 * Register the admin and `/api/system` hand routes.
 *
 * @param registry - The OpenAPI registry.
 */
export function registerAdminSystemOpenApi(registry: OpenAPIRegistry): void {
  registerAdminOpenApi(registry);
  registerSystemOpenApi(registry);
}

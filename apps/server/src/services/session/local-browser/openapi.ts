/**
 * The two human browser controls still served by hand: reading the browser's state and letting an
 * agent use a profile. Every other control is a capability, documented from its declaration
 * (`services/core/runtime-doors/local-browser/local-browser-doors.ts`).
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  LocalBrowserPersonStateSchema,
  LocalBrowserProfileBindSchema,
} from '@dorkos/shared/local-browser';
import { StepUpRequiredBodySchema } from '@dorkos/shared/step-up';
import { problemResponse } from '../../core/openapi/problem-openapi.js';

const authority = 'Only the owner on this computer can call this route. ';

/**
 * A browser refusal: a problem document whose `code` is the one a reader acts
 * on (`signing_in`, `history_refused`, `precondition_failed`) or `conflict`,
 * with a sentence written for a person.
 */
const refusal = problemResponse;

const forbidden = refusal(
  '`operator_only` (not at this computer), `owner_only`, or `person_only`: the caller is not the owner on this computer'
);
const failed = refusal('The browser operation failed');

/** Register the hand-served browser state read and profile share. */
export function registerLocalBrowserOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/local-browser/state',
    tags: ['Local browser'],
    summary: 'Read the browser connection',
    description:
      authority +
      'Reads the selected chat’s browser page, or Your browser when sessionId is omitted. ' +
      'Includes preparation, selected tab, sharing chat, Pause state, its handoff and latest sign-in.',
    request: {
      query: z.object({
        sessionId: z
          .string()
          .min(1)
          .max(256)
          .optional()
          .describe('Select this chat’s browser page. Omit it for Your browser.'),
      }),
    },
    responses: {
      200: {
        description: 'Current browser state, with its handoff and sign-in',
        content: { 'application/json': { schema: LocalBrowserPersonStateSchema } },
      },
      403: forbidden,
      409: refusal(
        '`signing_in` (finish signing in first), `history_refused`, or `conflict`: the browser cannot do this now'
      ),
      412: refusal('`precondition_failed`: the page changed since it was read'),
      500: failed,
    },
  });
  registry.registerPath({
    method: 'post',
    path: '/api/local-browser/profiles/{id}/agents',
    tags: ['Local browser'],
    summary: 'Let an agent use a browser profile',
    description:
      authority + 'Nothing changes until the person confirms it’s them through the step-up routes.',
    request: {
      params: z.object({ id: z.string() }),
      query: z.object({
        sessionId: z
          .string()
          .min(1)
          .max(256)
          .optional()
          .describe('The chat the agent uses the profile in. Without one, the request is refused.'),
      }),
      body: {
        required: true,
        content: { 'application/json': { schema: LocalBrowserProfileBindSchema } },
      },
    },
    responses: {
      428: {
        description: 'Held until the person confirms it’s them',
        content: { 'application/json': { schema: StepUpRequiredBodySchema } },
      },
      400: refusal('The request is invalid'),
      403: forbidden,
      404: refusal('The browser profile or agent no longer exists'),
      500: failed,
    },
  });
}

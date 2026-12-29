/**
 * The one human browser control still served by hand: reading the browser's state. Every other
 * control is a capability, documented from its declaration
 * (`services/core/runtime-doors/local-browser/local-browser-doors.ts`).
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { LocalBrowserPersonStateSchema } from '@dorkos/shared/local-browser';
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

/** Register the hand-served browser state read. */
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
}

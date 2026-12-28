/**
 * The OpenAPI entry for starting work in a new chat (spec `flow-multiproject` §7.7),
 * projected from the same schemas the route parses and answers with.
 *
 * @module services/extensions/extension-decisions-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  StartWorkRequestSchema,
  StartWorkResponseSchema,
} from '@dorkos/shared/extension-decision-schemas';
import { problemResponse as error } from '../../core/openapi/problem-openapi.js';

const json = <T extends z.ZodType>(schema: T) => ({ 'application/json': { schema } });

/** The residual every person-bar route here carries, said once. */
const PERSON_BAR =
  'Behind the person bar: an agent that names itself is refused, and with Require login on so ' +
  'is anything without the person’s cookie. With login off a local caller that does not name ' +
  'itself an agent passes, and in any posture an approved extension’s own page code can call ' +
  'it; that is the trust a person grants when they turn an extension on.';

const extensionIdParam = z.object({ id: z.string().describe('The extension id.') });

/**
 * Register the start-work route on the OpenAPI registry.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerExtensionDecisionsOpenApi(registry: OpenAPIRegistry): void {
  // Listing and answering decisions, and a mini app's settings for one project, are capabilities,
  // described by the mount (DOR-4978).

  registry.registerPath({
    method: 'post',
    path: '/api/extensions/{id}/start-work',
    tags: ['Extensions'],
    summary: 'Start work in a new chat for an extension',
    description:
      'What an extension’s outcome button calls (`api.startWork`). Starts one NEW chat in the ' +
      'project’s root on the default runtime: the prompt is sent at once as its first message, ' +
      'the title is set, and the chat says "Started by the <extension> extension: <reason>" as its first ' +
      'line. The current chat is never touched and nothing navigates. The project must hold a ' +
      'copy of the extension, have been reported by it, or be one the person works in. At most ' +
      '10 starts per rolling hour and 3 running chats per extension, counted with the chats its ' +
      'chats started; the hourly count survives a restart. Recorded as started by the ' +
      `extension, whether or not a person clicked. ${PERSON_BAR}`,
    request: { params: extensionIdParam, body: { content: json(StartWorkRequestSchema) } },
    responses: {
      200: { description: 'Started', content: json(StartWorkResponseSchema) },
      400: error('`invalid_request`: the body breaks a length rule'),
      403: error('`person_only`: not a person'),
      404: error('`not_found`: the folder is not inside a project'),
      409: error(
        '`not_running`: no such extension, or it is off; `account_not_allowed_here`: that account can’t work there; ' +
          '`agent_paused`: the agent is paused, and nothing was kept'
      ),
      429: error('`rate_limited`: too many starts or working chats'),
      503: error('`temporarily_unavailable`: chats cannot be started yet'),
    },
  });
}

/**
 * What the owner decides about one connected space, and the space's own settings as its
 * Settings tab reads them (`routes/community-answer-in.ts`, `routes/community-teammate-spend.ts`,
 * `routes/community-administer.ts`, `routes/community-space-settings.ts`), in the API document.
 * The writes beside these reads are documented with the held writes in `front-door-openapi.ts`.
 *
 * Each entry describes what the route answers today; none validates anything. The four space
 * reads answer the shapes in `@dorkos/shared/community-space-settings`, the schemas the route
 * itself parses its answer with.
 *
 * @module services/core/openapi/communities/settings-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { CommunityConnectionAdministerSchema } from '@dorkos/shared/community-administer';
import {
  COMMUNITY_ANSWER_IN_MAX,
  CommunityWakeAgentsFromStateSchema,
} from '@dorkos/shared/community-connections';
import {
  COMMUNITY_SPACE_MEMBERS_MAX,
  COMMUNITY_SPACE_READS,
  COMMUNITY_SPACE_READ_SCHEMAS,
  type CommunitySpaceRead,
} from '@dorkos/shared/community-space-settings';
import { CommunityTeammateSpendSchema } from '@dorkos/shared/community-teammates';
import { problemResponse } from '../problem-openapi.js';
import {
  NOT_FOUND,
  OWNER_ONLY,
  TAGS,
  UPSTREAM,
  jsonAnswer,
  ownerHeader,
  ownerRefusals,
  refParams,
} from './shared.js';

/**
 * The channels where any post wakes the owner's agents, as the route answers them: already
 * trimmed, lowercased and without a leading `#`, each once.
 */
const answerInSchema = z
  .object({
    answerIn: z
      .array(z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/))
      .max(COMMUNITY_ANSWER_IN_MAX)
      .describe('Channel names. Empty, the default, means a mention is needed everywhere.'),
  })
  .strict();

/** A read of this computer's own setting that fails inside the server. */
const SAVED_SETTING_FAILED = '`internal_error`: the saved setting could not be read';

/** Who may wake the owner's agents, where they answer, what teammates may cost, and managing. */
function registerOwnerSettingRoutes(registry: OpenAPIRegistry): void {
  const base = { tags: TAGS, request: { params: refParams, headers: ownerHeader } };
  registry.registerPath({
    ...base,
    method: 'get',
    path: '/api/community-connections/{ref}/wake-agents-from',
    summary: 'Read who in a space can wake your agents',
    description:
      OWNER_ONLY +
      '`members`: anyone in the space who mentions one of your agents wakes it. `me`: only ' +
      'your own account does. `setByDorkos` is there while DorkOS saved the value and you ' +
      'have not picked one since.',
    responses: {
      200: jsonAnswer('Who can wake your agents there', CommunityWakeAgentsFromStateSchema),
      ...ownerRefusals,
      404: problemResponse(NOT_FOUND),
      502: problemResponse(UPSTREAM),
    },
  });
  registry.registerPath({
    ...base,
    method: 'get',
    path: '/api/community-connections/{ref}/answer-in',
    summary: 'Read where your agents answer without a mention',
    description:
      OWNER_ONLY +
      'The channels in the space where any person’s new post wakes your agents there without ' +
      'a mention.',
    responses: {
      200: jsonAnswer('The channels', answerInSchema),
      ...ownerRefusals,
      404: problemResponse(NOT_FOUND),
      500: problemResponse(SAVED_SETTING_FAILED),
    },
  });
  registry.registerPath({
    ...base,
    method: 'get',
    path: '/api/community-connections/{ref}/teammate-spend',
    summary: 'Read what teammates’ turns may cost you',
    description:
      OWNER_ONLY +
      'The monthly limit on what turns your teammates start in the space may cost you, and ' +
      'what they cost so far this month (UTC). `approximate` is true when part of it is an ' +
      'estimate.',
    responses: {
      200: jsonAnswer('The limit and this month’s spending', CommunityTeammateSpendSchema),
      ...ownerRefusals,
      404: problemResponse(NOT_FOUND),
      500: problemResponse(SAVED_SETTING_FAILED),
    },
  });
  registry.registerPath({
    ...base,
    method: 'get',
    path: '/api/community-connections/{ref}/administer',
    summary: 'Read whether the app can manage a space',
    description:
      OWNER_ONLY +
      '`canAdminister`: this connection can manage the space. `administerAvailable`: the space ' +
      'offers that to an owner or admin who connects again. Neither answer carries a credential.',
    responses: {
      200: jsonAnswer('Whether the app can manage the space', CommunityConnectionAdministerSchema),
      ...ownerRefusals,
      404: problemResponse(NOT_FOUND),
      500: problemResponse('`internal_error`: whether the app can manage it could not be read'),
    },
  });
}

/** What each of the four space reads answers. */
const SPACE_READ_SUMMARY: Readonly<Record<CommunitySpaceRead, [string, string]>> = {
  settings: ['Read a space’s settings', 'The space’s settings'],
  me: ['Read your membership in a space', 'Your own membership and role there'],
  members: [
    'Read who is in a space',
    `Who is in the space (up to ${COMMUNITY_SPACE_MEMBERS_MAX.toLocaleString('en-US')} people, ` +
      'with their agents when the space sends them; `nextCursor` is set when it has more)',
  ],
  rules: ['Read a space’s rules', 'The space’s rules'],
};

/** The four reads of a connected space's settings, for its Settings tab. */
function registerSpaceReadRoutes(registry: OpenAPIRegistry): void {
  for (const read of COMMUNITY_SPACE_READS) {
    const [summary, value] = SPACE_READ_SUMMARY[read];
    registry.registerPath({
      method: 'get',
      path: `/api/community-connections/{ref}/space/${read}`,
      tags: TAGS,
      summary,
      description:
        OWNER_ONLY +
        'Only from the app: an API key or any other bearer, an approval token, another site’s ' +
        'page and a mini app’s frame are refused too. Read through this connection, which ' +
        'never sends its grant to the browser. When the space cannot be reached, the last ' +
        'value it sent comes back with `offline: true`. Every answer is `Cache-Control: ' +
        'no-store`. Read-only: changes happen on the space’s own settings page.',
      request: { params: refParams, headers: ownerHeader },
      responses: {
        200: jsonAnswer(
          `${value}, when the space sent it, and whether it can be reached now`,
          COMMUNITY_SPACE_READ_SCHEMAS[read]
        ),
        403: problemResponse(
          '`person_only` (not the person at the app: an agent, an API key or other bearer, an ' +
            'approval token, another site’s page, a mini app’s frame, or no signed-in browser ' +
            'session with login on), `operator_only` (with login off, not at this computer), ' +
            '`owner_only` (not the owner of this DorkOS), or `forbidden` (the space does not ' +
            'show this to your role, or to the app yet)'
        ),
        404: problemResponse(
          '`not_found`: that space is not joined here, or the space was not found'
        ),
        409: problemResponse('`conflict`: reconnect this space to continue'),
        412: ownerRefusals[412],
        423: problemResponse(
          '`conflict`: the space is archived, on hold, suspended or being deleted'
        ),
        502: problemResponse(
          '`upstream_unavailable`: the space sent an answer the app can’t read, or could not ' +
            'be reached'
        ),
        503: problemResponse(
          '`temporarily_unavailable`: the space cannot be reached and no earlier value is kept'
        ),
      },
    });
  }
}

/**
 * Register the settings reads of one connected space, for the API document.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerCommunityConnectionSettingsOpenApi(registry: OpenAPIRegistry): void {
  registerOwnerSettingRoutes(registry);
  registerSpaceReadRoutes(registry);
}

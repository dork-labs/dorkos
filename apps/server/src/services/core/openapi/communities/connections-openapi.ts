/**
 * This owner's space connections and the order the app shows them in
 * (`routes/community-connections.ts`), in the API document. Connecting
 * (`POST /api/community-connections`) is documented with the held writes in
 * `front-door-openapi.ts`.
 *
 * Each entry describes what the route answers today; none validates anything.
 *
 * @module services/core/openapi/communities/connections-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  CommunityConnectionDescriptorSchema,
  CommunityConnectionPollResponseSchema,
  CommunityDisconnectImpactSchema,
  CommunityDisconnectResponseSchema,
} from '@dorkos/shared/community-connections';
import {
  CommunityNavigationMoveRequestSchema,
  CommunityNavigationRememberInstallationRequestSchema,
  CommunityNavigationRememberRequestSchema,
  CommunityNavigationResolveResponseSchema,
  CommunityNavigationStateSchema,
} from '@dorkos/shared/community-navigation';
import { problemResponse } from '../problem-openapi.js';
import { registerCommunityConnectionSettingsOpenApi } from './settings-openapi.js';
import {
  NOT_FOUND,
  OWNER_ONLY,
  TAGS,
  UPSTREAM,
  VALIDATION,
  jsonAnswer,
  jsonBody,
  ownerHeader,
  ownerRefusals,
  refParams,
} from './shared.js';

/** One connection, as every answer in the group carries it. */
const connectionSchema = CommunityConnectionDescriptorSchema.openapi('CommunityConnection');

/** The owner's saved order and places, as every navigation answer carries it. */
const navigationSchema = CommunityNavigationStateSchema.openapi('CommunityNavigationState');

const OFFICIAL_ONLY =
  'With the spaces experiment off, only the official DorkOS space is in the answer. ';

const navigationAnswer = jsonAnswer('The owner’s saved order and places', navigationSchema);
const navigationRefusals = { ...ownerRefusals, 502: problemResponse(UPSTREAM) };

/** List, read, check, cancel and disconnect one owner's connections. */
function registerConnectionRoutes(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/community-connections',
    tags: TAGS,
    summary: 'List your space connections',
    description:
      OWNER_ONLY +
      'Every connection of this owner: pending, connected, or needing a reconnect. A connection ' +
      'that may read its space carries unread and mention counts. A space that does not answer ' +
      'in time keeps its last confirmed counts (`stale`) or none (`unavailable`), so one slow ' +
      'space never fails the list. ' +
      OFFICIAL_ONLY,
    request: { headers: ownerHeader },
    responses: {
      200: jsonAnswer(
        'This owner’s connections',
        z.object({ connections: z.array(connectionSchema) }).strict()
      ),
      ...ownerRefusals,
      502: problemResponse(UPSTREAM),
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/api/community-connections/{ref}',
    tags: TAGS,
    summary: 'Read one space connection',
    description:
      OWNER_ONLY +
      'One connection, after its space confirms what this connection may still do there. ' +
      'Unlike the list, it waits for the space’s full answer.',
    request: { params: refParams, headers: ownerHeader },
    responses: {
      200: jsonAnswer('The connection', z.object({ connection: connectionSchema }).strict()),
      ...ownerRefusals,
      404: problemResponse(NOT_FOUND),
      502: problemResponse(UPSTREAM),
    },
  });
  registry.registerPath({
    method: 'delete',
    path: '/api/community-connections/{ref}',
    tags: TAGS,
    summary: 'Disconnect from a space',
    description:
      OWNER_ONLY +
      'Removes the agents this DorkOS added to the space, ends this DorkOS’s access there, ' +
      'then removes the local copy and credential whatever the space answers. ' +
      '`remoteRevoked` is false when the space could not be told; `agentsNotRemoved` names the ' +
      'agents still there.',
    request: { params: refParams, headers: ownerHeader },
    responses: {
      200: jsonAnswer('Disconnected', CommunityDisconnectResponseSchema),
      ...ownerRefusals,
      404: problemResponse(NOT_FOUND),
      409: problemResponse('`pairing_busy`: another check of this connection is still running'),
      502: problemResponse(UPSTREAM),
    },
  });
  registry.registerPath({
    method: 'post',
    path: '/api/community-connections/{ref}/poll',
    operationId: 'communityConnections.poll',
    tags: TAGS,
    summary: 'Check whether a space approved this connection',
    description:
      OWNER_ONLY +
      'Asks the space once whether the person approved the pending connection on the space’s ' +
      'own page. On approval this computer keeps the credential, which never leaves it, and ' +
      'the answer carries the connected connection. On `expired` or `cancelled` the pending ' +
      'connection is removed and `connection` is null.',
    request: { params: refParams, headers: ownerHeader },
    responses: {
      200: jsonAnswer('Where the approval stands', CommunityConnectionPollResponseSchema),
      ...ownerRefusals,
      404: problemResponse(NOT_FOUND),
      409: problemResponse(
        '`pairing_busy` (another check of this connection is still running: keep waiting) or ' +
          '`reconnect_required` (the connection needs a reconnect)'
      ),
      502: problemResponse(UPSTREAM),
    },
  });
  registry.registerPath({
    method: 'post',
    path: '/api/community-connections/{ref}/cancel',
    tags: TAGS,
    summary: 'Cancel a pending space connection',
    description:
      OWNER_ONLY +
      'Tells the space to drop the pending approval request, and removes the pending ' +
      'connection here even when the space does not answer.',
    request: { params: refParams, headers: ownerHeader },
    responses: {
      204: { description: 'Cancelled' },
      ...ownerRefusals,
      404: problemResponse(NOT_FOUND),
      409: problemResponse('`pairing_busy`: another check of this connection is still running'),
      502: problemResponse(
        `${UPSTREAM}; or the connection is not pending. When the space did not answer, the ` +
          'pending connection is still removed here'
      ),
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/api/community-connections/{ref}/disconnect-impact',
    tags: TAGS,
    summary: 'See what disconnecting would remove',
    description:
      OWNER_ONLY +
      'The agents this DorkOS added to the space, which disconnecting removes from it. Read ' +
      'from this computer’s own records, so it answers while the space cannot be reached. A ' +
      'pending connection has none.',
    request: { params: refParams, headers: ownerHeader },
    responses: {
      200: jsonAnswer('What disconnecting would remove', CommunityDisconnectImpactSchema),
      ...ownerRefusals,
      404: problemResponse(NOT_FOUND),
      502: problemResponse(UPSTREAM),
    },
  });
}

/** The order of spaces in the app, and the last place opened in each. */
function registerNavigationRoutes(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/community-connections/navigation',
    tags: TAGS,
    summary: 'Read the order of your spaces',
    description:
      OWNER_ONLY +
      'The saved order of spaces in the app, the last page opened in this DorkOS, and the last ' +
      'room opened in each space. Spaces whose connection is gone or still pending are dropped ' +
      'first. ' +
      OFFICIAL_ONLY,
    request: { headers: ownerHeader },
    responses: { 200: navigationAnswer, ...navigationRefusals },
  });
  registry.registerPath({
    method: 'post',
    path: '/api/community-connections/navigation/move',
    tags: TAGS,
    summary: 'Move a space up or down',
    description: OWNER_ONLY + 'Moves one connected space one place up or down in the saved order.',
    request: { headers: ownerHeader, body: jsonBody(CommunityNavigationMoveRequestSchema) },
    responses: { 200: navigationAnswer, 400: VALIDATION, ...navigationRefusals },
  });
  registry.registerPath({
    method: 'put',
    path: '/api/community-connections/navigation/installation',
    tags: TAGS,
    summary: 'Remember the last page opened in this DorkOS',
    description:
      OWNER_ONLY + 'Saves the last page opened in this DorkOS, to return to when leaving a space.',
    request: {
      headers: ownerHeader,
      body: jsonBody(CommunityNavigationRememberInstallationRequestSchema),
    },
    responses: { 200: navigationAnswer, 400: VALIDATION, ...navigationRefusals },
  });
  registry.registerPath({
    method: 'put',
    path: '/api/community-connections/navigation/destination',
    tags: TAGS,
    summary: 'Remember the last room opened in a space',
    description:
      OWNER_ONLY +
      'Saves the room, thread and scroll place last opened in one space. It is saved only ' +
      'while the connection is live and the owner can still read that room; otherwise the ' +
      'saved state comes back unchanged.',
    request: { headers: ownerHeader, body: jsonBody(CommunityNavigationRememberRequestSchema) },
    responses: { 200: navigationAnswer, 400: VALIDATION, ...navigationRefusals },
  });
  registry.registerPath({
    method: 'get',
    path: '/api/community-connections/navigation/{ref}/destination',
    tags: TAGS,
    summary: 'Read where to reopen a space',
    description:
      OWNER_ONLY +
      'The place saved for one space, checked again first: it is answered only while the ' +
      'connection is live and the owner can still read its room. Otherwise `destination` is ' +
      'null and the saved place is forgotten.',
    request: { params: refParams, headers: ownerHeader },
    responses: {
      200: jsonAnswer('Where to reopen the space', CommunityNavigationResolveResponseSchema),
      ...navigationRefusals,
      404: problemResponse('`not_found`: the ref is not path-safe'),
    },
  });
}

/**
 * Register every space connection route the app's own owner calls, for the API document.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerCommunityConnectionsOpenApi(registry: OpenAPIRegistry): void {
  registerConnectionRoutes(registry);
  registerNavigationRoutes(registry);
  registerCommunityConnectionSettingsOpenApi(registry);
}

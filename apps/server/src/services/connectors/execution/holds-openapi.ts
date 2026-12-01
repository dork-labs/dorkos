/**
 * OpenAPI entry for cancelling a held connected-app action (spec
 * `trusted-by-default-flip` §5.6), projected from the schemas the route answers
 * with.
 *
 * @module services/connectors/execution/holds-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import {
  CancelHeldActionParamsSchema,
  CancelHeldActionResponseSchema,
} from '@dorkos/shared/connector-hold-schemas';
import { problemResponse } from '../../core/openapi/problem-openapi.js';

/**
 * Register the held-action route.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerConnectorHoldsOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'delete',
    path: '/api/connectors/holds/{holdId}',
    operationId: 'connectors.cancel_hold',
    tags: ['Connectors'],
    summary: "Cancel an agent's action before it runs",
    description:
      "On a Trusted install, an agent's high-risk action in a connected app waits 60 seconds " +
      'before it runs, and everyone is told. This cancels it, so it never runs. A person may ' +
      'cancel, and so may any agent except the one that asked for the action. It cannot undo ' +
      'an action that already ran.',
    request: { params: CancelHeldActionParamsSchema },
    responses: {
      200: {
        description: 'Cancelled. The action will not run.',
        content: { 'application/json': { schema: CancelHeldActionResponseSchema } },
      },
      403: problemResponse('`forbidden`: the caller is the agent that asked for the action'),
      404: problemResponse(
        '`hold_not_waiting`: no action is waiting under that id. It already ran, was cancelled, or DorkOS restarted'
      ),
    },
  });
}

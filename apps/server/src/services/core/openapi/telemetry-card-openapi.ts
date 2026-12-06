/**
 * OpenAPI entry for `POST /api/sharing-card/shown` (`routes/telemetry-card.ts`,
 * ADR 261122-133041). Bodies are `@dorkos/shared/telemetry-card`'s schemas.
 *
 * A hand route, not a capability, on purpose: a capability projects onto MCP
 * and the CLI, and the ADR asks that no agent call can record "shown".
 *
 * @module services/core/openapi/telemetry-card-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';

import { CardShownBodySchema, CardShownResultSchema } from '@dorkos/shared/telemetry-card';

import { problemResponse } from './problem-openapi.js';

/**
 * Register the route.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerTelemetryCardOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'post',
    path: '/api/sharing-card/shown',
    operationId: 'telemetry.cardShown',
    tags: ['Telemetry'],
    summary: 'Say the first-run sharing card rendered',
    description:
      "The DorkOS app's first-run card for the per-build sharing default says it rendered, " +
      "with the viewing browser's time zone and locale. The server records it in " +
      '`telemetry.channelNotice`, which no config door can write. Only a person, from one of ' +
      "this server's own pages, as JSON: an agent, an approval token, a program credential or " +
      'another site is refused. A render counts only with a signed-in session or the desktop ' +
      "app's per-launch key in `X-DorkOS-Card-Key`; without either the answer is `202` and " +
      'nothing is recorded. Nothing is recorded while the per-build default is off, under a ' +
      'kill switch, or once a person has answered. There is no MCP tool for it.',
    request: {
      body: { content: { 'application/json': { schema: CardShownBodySchema } } },
    },
    responses: {
      200: {
        description: 'Whether the render was recorded, and the record now held',
        content: { 'application/json': { schema: CardShownResultSchema } },
      },
      202: {
        description:
          '`not_proved_here`: no signed-in session and no desktop key, so nothing was recorded',
        content: { 'application/json': { schema: CardShownResultSchema } },
      },
      400: problemResponse('`invalid_request`: the body is not a time zone and locale'),
      403: problemResponse(
        '`person_only` (not a person), or `origin_not_allowed` (not from the app’s own page)'
      ),
    },
  });
}

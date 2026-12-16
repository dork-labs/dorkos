/**
 * OpenAPI entry for the first-run route (`routes/onboarding.ts`), projected
 * from the schemas it parses and answers with. DorkBot's welcome is a capability,
 * projected from its own declaration (`welcome-capability.ts`).
 *
 * @module services/core/onboarding/onboarding-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { FirstRunResultSchema } from '@dorkos/shared/onboarding-schemas';
import { problemResponse } from '../openapi/problem-openapi.js';

/**
 * The request body as documented. The route parses `FirstRunRequestSchema`,
 * whose custom setup refuses a key reference with `z.never()`, which OpenAPI
 * cannot express; this flattens the same union for the reference page.
 */
const FirstRunRequestDocSchema = z.object({
  path: z.enum(['dorkos', 'own', 'none']),
  choice: z
    .object({
      kind: z.enum(['openai', 'anthropic', 'openrouter', 'local', 'custom', 'agent-app']),
      apiKey: z.string().optional(),
      inference: z
        .record(z.string(), z.unknown())
        .optional()
        .describe('For `custom`: source, provider, protocol, endpoint, model and limits'),
    })
    .optional()
    .describe('For `own`: what was picked in the Own AI list'),
});

/**
 * Register the first-run route.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerOnboardingOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'post',
    path: '/api/onboarding/first-run',
    tags: ['Onboarding'],
    summary: 'Record and set up the path picked on the Welcome screen',
    description:
      'Calls run one at a time. Checks the key and reads the service model list with it first, ' +
      'and writes nothing when the key is refused (by DorkOS, or a 401 or 403 from the ' +
      'service). Any other failed read keeps the key and starts on the service usual model ' +
      '(`modelListed: false`). Then undoes what an earlier pick set up (a ' +
      'credits record goes back to the own sign-in, the default runtime and DorkBot go back to ' +
      'what they were) and applies this one: DorkOS moves the default runtime and DorkBot to ' +
      'DorkOS, clears the model setup so DorkOS picks the model, and leaves credits to the new ' +
      'link; Own AI saves the key (or finds the local model) with the model DorkOS picked from ' +
      "the service's list and turns credits off for DorkOS; no account records the path only. " +
      'This computer and its owner only.',
    request: {
      body: { content: { 'application/json': { schema: FirstRunRequestDocSchema } } },
    },
    responses: {
      200: {
        description: 'What the pick set up',
        content: { 'application/json': { schema: FirstRunResultSchema } },
      },
      400: problemResponse('`invalid_request`: not a known path, or the key or setup was refused'),
      403: problemResponse(
        '`operator_only`: not this computer. `person_only` or `owner_only`: not the owner'
      ),
      409: problemResponse('`already_resolved`: the first run is finished or dismissed'),
      502: problemResponse(
        '`upstream_unavailable`: a model on this computer did not answer; nothing was saved'
      ),
    },
  });
}

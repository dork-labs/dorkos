/**
 * OpenAPI entries for the account-rule routes (spec `flow-multiproject` §8.6),
 * projected from the same schemas the routes parse and answer with.
 *
 * @module services/core/usage/account-eligibility-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import {
  AccountEligibilityResponseSchema,
  ProjectWithoutCreditsRequestSchema,
} from '@dorkos/shared/project-schemas';
import { problemResponse as error } from '../openapi/problem-openapi.js';

const PERSON_BAR =
  'Only a person may call it: a request from another site, a caller that names itself an agent ' +
  '(`X-DorkOS-Agent`), and, with Require login on, a caller without a signed-in session are ' +
  'refused with `403`. With Require login off, a local caller that sends no agent header is ' +
  "trusted, and an approved extension's own browser code shares the app's page, so it passes " +
  'in either posture. Each change is recorded in Activity.';

/**
 * Register the account-rule route still served by hand. The rest are capabilities on the mount
 * (`runtime-doors/account-rules/account-rule-capabilities.ts`, DOR-4978), which document
 * themselves.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerAccountEligibilityOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'post',
    path: '/api/runtimes/claude-code/project-accounts/without-credits',
    tags: ['Runtimes'],
    summary: 'Keep DorkOS credits out of a session’s project',
    description:
      'Gives the project the session’s folder is in an allow list without DorkOS credits: its ' +
      'current list, or every account it may use today. Answers with the project’s new ' +
      'eligibility and what a new chat there would run on now. ' +
      `${PERSON_BAR}`,
    request: {
      body: { content: { 'application/json': { schema: ProjectWithoutCreditsRequestSchema } } },
    },
    responses: {
      200: {
        description: 'The project and every account, after the change',
        content: { 'application/json': { schema: AccountEligibilityResponseSchema } },
      },
      400: error('The body is not valid'),
      403: error('Not a person, or the folder is outside the directory boundary'),
      404: error('The session is not known'),
      409: error('The session’s folder is not in a project (a git repository)'),
      500: error('The change could not be saved'),
    },
  });
}

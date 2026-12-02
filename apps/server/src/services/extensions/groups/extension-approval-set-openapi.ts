/**
 * OpenAPI entry for "Allow all": the one answer that approves each member on
 * its own (DOR-3583). The sets a person can be asked about are
 * `extensions.list_approval_sets`, described by the mount (DOR-4978).
 *
 * @module services/extensions/groups/extension-approval-set-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  ApprovalSetResultSchema,
  ApproveExtensionSetRequestSchema,
} from '@dorkos/shared/extension-approval-schemas';
import { problemResponse as error } from '../../core/openapi/problem-openapi.js';

/**
 * Register the "Allow all" route.
 *
 * @param registry - The OpenAPI registry.
 */
export function registerExtensionApprovalSetOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'post',
    path: '/api/extensions/approve-set',
    tags: ['Extensions'],
    summary: 'Allow every waiting extension a plugin installed',
    description:
      'Derives the plugin’s waiting members from DorkOS’s own records and refuses unless the ' +
      'request names exactly those, and unless `setHash` (over each member’s id, version, ' +
      'digest and permission set) matches. Only after every check passes is each member ' +
      'approved, one at a time with its own digest: N approvals and N Activity entries, nothing ' +
      'stored about the group; each Activity entry is written as its member is allowed. A ' +
      'member that fails for any reason is reported in `results`, and the rest go on. The same ' +
      'person bar as approving one extension applies, and there is no MCP tool for this.',
    request: {
      body: { content: { 'application/json': { schema: ApproveExtensionSetRequestSchema } } },
    },
    responses: {
      200: {
        description: 'Each member’s result; `allAllowed` only when every one was allowed',
        content: {
          'application/json': {
            schema: z.object({
              results: z.array(ApprovalSetResultSchema),
              allAllowed: z.boolean(),
            }),
          },
        },
      },
      400: error('`invalid_request`: the body is not a set'),
      401: error('`unauthenticated`: login is on and the caller is not signed in'),
      403: error(
        '`person_only` (an agent or another site), `not_from_network`, or `forbidden` (several at ' +
          'once from another device)'
      ),
      409: error(
        '`conflict`, nothing was turned on: a member was not installed by this plugin, or more ' +
          'than 10 wait (`detail` says which)'
      ),
      412: error(
        '`precondition_failed`, nothing was turned on: the set or a member’s files or ' +
          'permissions changed since the card'
      ),
    },
  });
}

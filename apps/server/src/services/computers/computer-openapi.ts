/** Public experimental computer API; private endpoints and credentials are never documented. */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { problemResponse } from '../core/openapi/problem-openapi.js';

const success = z.object({ ok: z.literal(true) }).strict();
const headers = z.object({
  'X-Client-Id': z
    .string()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z0-9_-]+$/),
});
const response = (schema: z.ZodType, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});

/**
 * Register the one hand route left on the admitted computer surface, returning control. Every
 * other computer path is documented from its capability (DOR-4978).
 */
export function registerComputerOpenApi(registry: OpenAPIRegistry): void {
  const operations: {
    method: 'delete';
    path: string;
    summary: string;
    schema: z.ZodType;
    body?: z.ZodType;
    /** Pinned by hand where the path was renamed, so the generated client keeps its name. */
    operationId?: string;
  }[] = [
    {
      method: 'delete',
      path: '/control',
      summary: 'Return control and release held input',
      schema: success,
      body: z.object({ leaseId: z.string().min(1).max(128) }).strict(),
    },
  ];
  for (const operation of operations)
    registry.registerPath({
      method: operation.method,
      path: `/api/computers${operation.path}`,
      ...(operation.operationId ? { operationId: operation.operationId } : {}),
      tags: ['Computers'],
      summary: operation.summary,
      description:
        'Experimental local computer. Only the account owner may use this route. X-Client-Id identifies the admitted app window; it is required on reads and actions. Requests never accept guest endpoints, credentials or host paths. Control and input are bound to the app window and current generation. With login enabled, the existing login cookie is required. Errors expose a safe code, never private guest details. Stop can return cleanup-uncertain; that response does not confirm physical shutdown.',
      request: {
        headers,
        ...(operation.body
          ? {
              body: { required: true, content: { 'application/json': { schema: operation.body } } },
            }
          : {}),
      },
      responses: {
        200: response(operation.schema, 'Observed result'),
        400: problemResponse(
          'No app window (`invalid_request`), a body that fails its checks, the experiment off ' +
            '(`computer_disabled`), an unsupported host (`computer_unsupported`), or a sign-in ' +
            'needed inside it (`computer_sign_in_required`)'
        ),
        403: problemResponse('The caller is not the account owner (`person_only`, `owner_only`)'),
        409: problemResponse(
          'Control lost (`computer_control_lost`) or cleanup unconfirmed ' +
            '(`computer_cleanup_uncertain`)'
        ),
        503: problemResponse(
          'Computer unavailable or not ready (`temporarily_unavailable`), or setup failed ' +
            '(`computer_setup_failed`)'
        ),
      },
    });
}

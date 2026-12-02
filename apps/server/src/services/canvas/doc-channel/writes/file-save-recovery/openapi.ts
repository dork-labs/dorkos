/** Read-only filesystem effect contract; generated API artifacts remain normal build outputs. */
import { z } from 'zod';
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import {
  FileSaveRecoverBodySchema,
  FileSaveRecoverResultSchema,
} from '@dorkos/shared/file-save/recovery';
import { problemResponse } from '../../../../core/openapi/problem-openapi.js';
/**
 * Register proof-only recovery API documentation. Its current-birth discovery
 * (`GET .../file-saves`) is a capability the mount documents.
 */
export function registerFileSaveRecoveryOpenApi(registry: OpenAPIRegistry): void {
  const id = z.string().min(1).max(200);
  const failures = {
    400: problemResponse('`invalid_request`: invalid recovery input'),
    404: problemResponse(
      '`not_found`: current owning chat document or original operation unavailable; `detail` names the check that refused, for the owner'
    ),
    503: problemResponse(
      '`temporarily_unavailable`: evidence, authority or storage unavailable; no fence is cleared'
    ),
  };
  registry.registerPath({
    method: 'post',
    path: '/api/canvas/docs/{id}/file-saves/{eventId}/recover',
    tags: ['Canvas'],
    summary: 'Inspect or complete one original save receipt without repeating its file effect',
    description:
      'Accepts only expected full incarnation. Exact owner/source/path/replacement inode+hash and canonical gate are required for original staged completion. Prepared-without-replacement remains manual. A returned receipt is historical; current match is a separately observed classification. Existing history-only routing stays history-only; frozen original routes are never reselected.',
    request: {
      params: z.object({ id, eventId: z.string().uuid() }),
      body: {
        required: true,
        content: { 'application/json': { schema: FileSaveRecoverBodySchema } },
      },
    },
    responses: {
      200: {
        description:
          'Historical receipt, no-op, proven failed or unresolved review; no rename/write',
        content: { 'application/json': { schema: FileSaveRecoverResultSchema } },
      },
      ...failures,
    },
  });
}

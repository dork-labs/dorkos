/** Contract for the one door that answers what a chat's turn waits on. */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { SessionAnswerRequestSchema } from '@dorkos/shared/schemas';
import { StepUpRequiredBodySchema } from '@dorkos/shared/step-up';
import { problemResponse } from '../../core/openapi/problem-openapi.js';

/** Register `POST /api/sessions/{sessionId}/answers`. */
export function registerSessionApprovalOpenApi(registry: OpenAPIRegistry): void {
  const json = <T extends z.ZodType>(schema: T) => ({ 'application/json': { schema } });
  const failure = problemResponse;
  registry.registerPath({
    method: 'post',
    path: '/api/sessions/{sessionId}/answers',
    tags: ['Sessions'],
    summary: 'Answer what a chat is waiting on',
    description:
      'One door for every answer: the body names its `kind`. `approve` and `deny` answer one ' +
      'tool call; `approve-batch` and `deny-batch` answer several; `answer` answers an ' +
      'AskUserQuestion; `elicitation` answers an MCP server’s form. A body that mixes two ' +
      'kinds is refused. Away from this computer, a yes needs fresh confirmation bound to the ' +
      'pending request, and a batch yes of more than one is refused: confirm each request ' +
      'separately. Denying does not ask for confirmation.',
    request: {
      params: z.object({ sessionId: z.string().uuid() }),
      body: { content: json(SessionAnswerRequestSchema) },
    },
    responses: {
      200: {
        description: 'Answered: `ok` for one answer, `results` for a batch',
        content: json(
          z.union([
            z.object({ ok: z.boolean() }),
            z.object({ results: z.array(z.object({ toolCallId: z.string(), ok: z.boolean() })) }),
          ])
        ),
      },
      400: failure('`invalid_request`: the body or the chat id failed its checks'),
      401: failure('`unauthenticated`: sign-in is on and nobody is signed in'),
      403: failure(
        'Only a person may answer (`person_only`); a yes, or typed words, from the network ' +
          '(`not_from_network`); a remote batch yes of more than one (`forbidden`)'
      ),
      404: failure('`not_found`: nothing of that kind is waiting for an answer'),
      409: failure('`already_resolved`: it was already answered'),
      428: {
        description: 'Fresh confirmation for this request is required before granting it',
        content: json(StepUpRequiredBodySchema),
      },
    },
  });
}

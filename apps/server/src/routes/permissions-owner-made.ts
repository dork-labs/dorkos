/**
 * The "agents you made" writes (spec `fewer-asks` §7.3), mounted by
 * `createPermissionsRoutes` with its own person bars, so they clear exactly what
 * every permission write clears. The list is `permissions.list_owner_made` on the
 * capability mount.
 *
 * A mark hands the agent the owner's global choices (the Outside text switch,
 * trusted sources), so a write that marks is a raise: refused from the network,
 * and confirmed first. One that only unmarks, or leaves things as they are,
 * answers at once.
 *
 * @module routes/permissions-owner-made
 */
import type { Context, Hono } from 'hono';
import type { z } from 'zod';
import {
  AnswerOwnerMadeMovedBodySchema,
  AnswerOwnerMadePromptBodySchema,
  SetOwnerMadeBodySchema,
} from '@dorkos/shared/permissions';
import { problem, readJsonBody, validationProblem } from '@dorkos/http-kit';
import type { ApiEnv } from '../http/api-chain.js';
import { networkRaiseRefusal } from '../services/core/auth/sessions/network-raise-guard.js';
import {
  answerOwnerMadeMoved,
  answerOwnerMadePrompt,
  ownerMadeMovedReason,
  setOwnerMade,
  type PermissionWriter,
} from '../services/core/permissions/index.js';

/** The bars and helpers the owner-made writes share with every permission route. */
export interface OwnerMadeRouteBars {
  /** Both person bars; the writer to record, or the refusal to answer with. */
  person: (c: Context<ApiEnv>) => { writer: PermissionWriter } | { refusal: Response };
  /** Whether the request came over the network. */
  fromNetwork: (c: Context<ApiEnv>) => boolean;
  /** A raise waits for the owner to confirm; anything else runs now. */
  raiseOrRun: (
    c: Context<ApiEnv>,
    raises: boolean,
    held: { target: string; input: unknown; reason: string },
    run: () => Promise<Response>
  ) => Promise<Response>;
  /** A permission error as its problem document. */
  sendPermissionError: (c: Context<ApiEnv>, err: unknown) => Response;
}

/**
 * Mount the three owner-made writes on the permission routes.
 *
 * @param router - The permission routes, mounted at `/api`.
 * @param bars - See {@link OwnerMadeRouteBars}.
 */
export function registerOwnerMadeRoutes(router: Hono<ApiEnv>, bars: OwnerMadeRouteBars): void {
  const { person, fromNetwork, raiseOrRun, sendPermissionError } = bars;
  const ownerMadeRoute =
    <T>(
      schema: z.ZodType<T>,
      plan: (body: T, c: Context<ApiEnv>) => { raises: boolean; target: string; reason: string },
      write: (body: T, writer: PermissionWriter, c: Context<ApiEnv>) => Promise<unknown>
    ) =>
    async (c: Context<ApiEnv>): Promise<Response> => {
      const caller = person(c);
      if ('refusal' in caller) return caller.refusal;
      const body = schema.safeParse(readJsonBody(c));
      if (!body.success) return validationProblem(c, body.error);
      const { raises, target, reason } = plan(body.data, c);
      if (fromNetwork(c) && raises) {
        return problem(c, 'not_from_network', { detail: networkRaiseRefusal().error });
      }
      const run = async () => {
        try {
          return c.json(await write(body.data, caller.writer, c));
        } catch (err) {
          return sendPermissionError(c, err);
        }
      };
      return raiseOrRun(c, raises, { target, input: body.data, reason }, run);
    };

  router.put(
    '/agents/:agentId/owner-made',
    ownerMadeRoute(
      SetOwnerMadeBodySchema,
      (b, c) => ({
        raises: b.made,
        target: c.req.param('agentId') ?? '',
        reason: 'Mark an agent as one you made.',
      }),
      (b, writer, c) => setOwnerMade(c.req.param('agentId') ?? '', b.made, writer, b.surface)
    )
  );

  // The one-time question after the update: which of these agents did you make?
  router.post(
    '/permissions/owner-made/answer',
    ownerMadeRoute(
      AnswerOwnerMadePromptBodySchema,
      (b) => ({
        raises: b.answer === 'confirmed' && b.agentIds.length > 0,
        target: 'owner-made',
        reason: 'Mark agents as ones you made.',
      }),
      (b, writer) => answerOwnerMadePrompt(b.answer, b.agentIds, writer)
    )
  );

  // The Inbox notice for marked agents that moved: mark some again, leave the rest. Its card names
  // each agent and the folder it is in now, since that folder is what the yes counts for.
  router.post(
    '/permissions/owner-made/moved',
    ownerMadeRoute(
      AnswerOwnerMadeMovedBodySchema,
      (b) => ({
        raises: b.marked.length > 0,
        target: 'owner-made',
        reason: ownerMadeMovedReason(b.marked),
      }),
      (b, writer) => answerOwnerMadeMoved(b.marked, b.left, writer)
    )
  );
}

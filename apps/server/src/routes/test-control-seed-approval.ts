import { env } from '../env.js';
import { scanHookRequests } from '../services/harness/project-with-consent.js';
import {
  describeHookProjection,
  summariseHookProjection,
  HOOK_CARD_PRESENTATION,
} from '../services/harness/hook-card.js';
/**
 * `POST /api/test/seed-approval`, one of the test-control routes: raise a
 * request card for an action no agent can reach yet. Test runtime only, like
 * every route under `/api/test`.
 *
 * @module routes/test-control-seed-approval
 */
import type { Hono } from 'hono';
import { z } from 'zod';
import { PERMISSION_AREA_IDS } from '@dorkos/shared/permissions';
import { argumentsOf, hashApprovalInput } from '../services/core/approvals/index.js';
import {
  hookProjectionBinding,
  isRepoPinCapabilityId,
} from '../services/core/approvals/computer-asks/index.js';
import type { ApiEnv } from '../http/api-chain.js';
import { problem, readJsonBody, validationProblem } from '@dorkos/http-kit';
import type { TestControlDeps } from './test-control.js';

/** What `POST /api/test/seed-approval` needs to raise one request card. */
const seedApprovalSchema = z.object({
  /**
   * A real capability id, so the card's title and tier come from the registry.
   * Never a repo-pin card: only the launch raises those (DOR-3359).
   */
  capabilityId: z
    .string()
    .min(1)
    .refine((id) => !isRepoPinCapabilityId(id), 'Repo-pin cards are raised only by a launch.'),
  /** The registered agent the card says asked. */
  agentPath: z.string().min(1),
  /** The permission area the request is in. A floor area draws the floor card. */
  area: z.enum(PERMISSION_AREA_IDS),
  /** The sentence the card shows. */
  summary: z.string().min(1).max(500),
  /** A throwaway test project whose real installed hooks should be reviewed. */
  hookProject: z.string().min(1).optional(),
});

/**
 * Mount `POST /seed-approval`: raise a request card for an action no agent can
 * reach yet in this phase, such as one in a floor area (spec
 * `agent-permissions` phase 2 verification). It records the approval exactly
 * as the gate's `ask()` would, through the real approval service, so the card a
 * test answers is the production card. The agent must be registered here, for
 * the reason `/agent-token` gives.
 *
 * @param router - The test-control router.
 * @param deps - Where the mesh and the approval service come from.
 */
export function registerSeedApprovalRoute(
  router: Hono<ApiEnv>,
  deps: Pick<TestControlDeps, 'meshCore' | 'approvals'>
): void {
  router.post('/seed-approval', async (c) => {
    const parsed = seedApprovalSchema.safeParse(readJsonBody(c));
    if (!parsed.success) {
      return validationProblem(c, parsed.error);
    }
    const { capabilityId, agentPath, area, summary } = parsed.data;
    const agent = deps.meshCore?.()?.getByPath(agentPath);
    if (!agent) {
      return problem(c, 'not_found', { detail: 'No agent is registered at that path.' });
    }
    const approvals = deps.approvals?.();
    if (!approvals) {
      return problem(c, 'temporarily_unavailable', {
        detail: 'The approval service isn’t running on this server.',
      });
    }
    const hook =
      parsed.data.hookProject && capabilityId === 'harness.project_hooks'
        ? scanHookRequests(parsed.data.hookProject, env.DORK_HOME ?? '').at(0)
        : undefined;
    if (parsed.data.hookProject && !hook) {
      return problem(c, 'invalid_request', { detail: 'No test hooks found.' });
    }
    const ticket = approvals.request({
      capabilityId,
      inputHash: hashApprovalInput({ seeded: summary }),
      summary,
      // The sentence is the whole request: there is no call behind a seeded card.
      wholeRequest: { arguments: {} },
      requestedBy: agent.displayName ?? agent.name,
      requestedByPath: agentPath,
      area,
      ...(hook
        ? {
            ...hookProjectionBinding(hook, true),
            summary: summariseHookProjection(hook),
            detail: describeHookProjection(hook),
            wholeRequest: { arguments: argumentsOf(hook) },
            packageRequest: {
              kind: 'hooks' as const,
              presentation: HOOK_CARD_PRESENTATION,
              request: hook,
              options: { notInstalledByDorkos: true },
            },
          }
        : {}),
    });
    return c.json({ approvalId: ticket.approvalId });
  });
}

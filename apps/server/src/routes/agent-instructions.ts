/**
 * The agent instructions views, for a person (spec `context-viewer` phase 3).
 *
 * - `GET /api/agent-instructions`           what every agent is told, as a template
 * - `GET /api/agents/:id/instructions`      what one agent will be told
 *
 * Both take `?runtime=&place=&level=`. Both are the PERSON's: an agent caller
 * is refused, and with login on only a browser session counts. The person's
 * template carries per-block override counts; an agent never reads those, nor
 * any other agent's preview (Security ruling 8). An agent reads the template,
 * without values, through its own observe tool (`agent-instructions-capability.ts`).
 *
 * Read only. Nothing here edits a block: that is phase 5, behind its own
 * person-only routes and deep review.
 *
 * @module routes/agent-instructions
 */
import { Hono, type Context } from 'hono';
import {
  InstructionsQuerySchema,
  InstructionsRuntimeSchema,
  type InstructionsRuntime,
} from '@dorkos/shared/agent-instructions-schemas';
import type { HomeResolution } from '@dorkos/shared/agent-facts';
import type { AgentRegistryPort } from '@dorkos/shared/agent-runtime';
import type { TurnRulesTools } from '@dorkos/shared/turn-rules';
import { readCallerAuthority, requireOperatorCookieUnderLogin } from '../lib/caller-authority.js';
import type { ApiEnv } from '../http/api-chain.js';
import { honoRequestFacts } from '../http/request-facts.js';
import { resolveDecisionAuthority } from '../services/core/approvals/index.js';
import { resolveAgentHome, homeOf } from '../services/core/agent-identity/index.js';
import { buildInstructionsView } from '../services/runtimes/context-preview/preview.js';
import { problem, validationProblem } from '@dorkos/http-kit';

/** What the routes read, resolved per request. */
export interface AgentInstructionsRouterDeps {
  /** The registered folder of an agent, or `undefined` when there is no such agent. */
  agentPath(agentId: string): string | undefined;
  /** The runtime an agent at a folder runs on. */
  runtimeType(agentPath: string): Promise<string>;
  /** The list the space computes for an agent's turns; `undefined` when it could not. */
  tools(home: HomeResolution): Promise<Omit<TurnRulesTools, 'held'> | undefined>;
  /** The agent registry, or `undefined` before boot finishes. */
  meshCore(): AgentRegistryPort | undefined;
}

/** The sentence an agent caller reads. */
const ONLY_A_PERSON = 'Only a person can read this view. Agents can read the template.';

/**
 * Refuse anything but a person.
 *
 * @returns The refusal, or `undefined` to carry on.
 */
function refuseNonPerson(c: Context<ApiEnv>): Response | undefined {
  const facts = honoRequestFacts(c);
  const authority = resolveDecisionAuthority(readCallerAuthority(facts));
  if (!authority.allowed) {
    // A signed-out caller under login is asked to sign in; anyone else is not a person.
    return authority.status === 401
      ? problem(c, 'unauthenticated', { detail: ONLY_A_PERSON })
      : problem(c, 'person_only', { detail: ONLY_A_PERSON });
  }
  if (requireOperatorCookieUnderLogin(facts, 'agent instructions')) {
    return problem(c, 'person_only', { detail: ONLY_A_PERSON });
  }
  return undefined;
}

/**
 * The viewer's runtime for an agent's own runtime, defaulting to Claude Code
 * for one the viewer cannot show.
 *
 * @param type - The agent's runtime type.
 */
function viewerRuntime(type: string): InstructionsRuntime {
  const parsed = InstructionsRuntimeSchema.safeParse(type);
  return parsed.success ? parsed.data : 'claude-code';
}

/**
 * The agent instructions routes, to mount at `/api`. Only their two concrete
 * paths are registered.
 *
 * @param deps - How to find an agent and its runtime.
 */
export function createAgentInstructionsRoutes(deps: AgentInstructionsRouterDeps): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();

  router.get('/agent-instructions', async (c) => {
    const refusal = refuseNonPerson(c);
    if (refusal) return refusal;
    const query = InstructionsQuerySchema.safeParse(c.req.query());
    if (!query.success) return validationProblem(c, query.error);
    return c.json(
      await buildInstructionsView({
        runtime: query.data.runtime ?? 'claude-code',
        place: query.data.place,
        level: query.data.level,
        audience: 'person',
      })
    );
  });

  router.get('/agents/:id/instructions', async (c) => {
    const refusal = refuseNonPerson(c);
    if (refusal) return refusal;
    const query = InstructionsQuerySchema.safeParse(c.req.query());
    if (!query.success) return validationProblem(c, query.error);
    const id = c.req.param('id');
    const folder = deps.agentPath(id);
    const anchor = folder ? resolveAgentHome(folder) : undefined;
    const home = anchor && homeOf(anchor);
    if (!folder || !anchor || !home) {
      return problem(c, 'not_found', { detail: 'No agent with that id.' });
    }
    const runtime = query.data.runtime ?? viewerRuntime(await deps.runtimeType(folder));
    return c.json(
      await buildInstructionsView({
        runtime,
        place: query.data.place,
        level: query.data.level,
        audience: 'person',
        agent: { id, home, cwd: folder, tools: await deps.tools(anchor) },
        meshCore: deps.meshCore() ?? null,
      })
    );
  });

  return router;
}

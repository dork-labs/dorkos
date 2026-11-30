import { Hono } from 'hono';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import { runtimeRegistry } from '../services/core/runtime-registry.js';
import { sessionAgentById } from '../services/core/agent-identity/session-agent.js';
import { CommandsQuerySchema } from '@dorkos/shared/schemas';
import { validateBoundary, BoundaryError } from '../lib/boundary.js';
import { logger } from '../lib/logger.js';
import type { ApiEnv } from '../http/api-chain.js';
import { readQuery } from '../http/request-query.js';
import { problem, sendProblem, validationProblem } from '@dorkos/http-kit';
import { boundaryProblem } from '../http/problems/boundary-refusal.js';
import { PageQuerySchema } from '@dorkos/shared/paging';
import { answerQueriedPage } from '../lib/paging/hand-route-page.js';
import { listPosition } from '../lib/paging/keyset-page.js';
import { honoRequestFacts } from '../http/request-facts.js';
import { commandChatScope, type CommandChatDeps } from './command-chat-scope.js';

/** The route's own query, and the page's `cursor` and `limit`. */
const CommandsPageQuerySchema = CommandsQuerySchema.extend(PageQuerySchema.shape);

/**
 * The slash-command routes.
 *
 * @param deps - The person's chat sources and the room binding port, for a
 *   person's own chat; without them every chat lists as before.
 */
export function createCommandRoutes(deps: CommandChatDeps = {}) {
  const router = new Hono<ApiEnv>();

  /**
   * GET /api/commands — list slash commands for the resolved runtime.
   *
   * Resolution priority (mirrors `GET /api/models`):
   * 1. An explicit `runtime` query param — validated against the registry (400 on
   *    unknown). This is the not-yet-started-session path: a brand-new session has
   *    no `session_metadata` row, so resolving by `sessionId` alone would infer
   *    the default (`claude-code`) and wrongly show Claude's commands for a Codex
   *    session before its first message.
   * 2. Else a `sessionId` — resolves the runtime owning that session.
   * 3. Else the default runtime — the legitimate cold-discovery path for screens
   *    without session context (onboarding, first-run, command palette before any
   *    session is active).
   *
   * A page at a time, in the runtime's own order (DOR-4982): each page reads the
   * registry again, so a caller sends `refresh` with the first page only.
   *
   * With a `sessionId`, the session's agent is read from what the server recorded
   * for it, never from the request, so a session working outside its agent's home
   * also lists that agent's own skills (DOR-5250).
   *
   * A person's own chat resolves its runtime and folder as its first Send would
   * (`command-chat-scope.ts`). A runtime that runs installed package commands
   * lists them only for that independently known folder, never for a folder the
   * request names (DOR-4440).
   */
  router.get('/', async (c) => {
    const parsed = CommandsPageQuerySchema.safeParse(readQuery(c));
    if (!parsed.success) {
      return validationProblem(c, parsed.error);
    }
    const refresh = parsed.data.refresh === 'true';
    const runtimeParam = parsed.data.runtime;
    const sessionId = parsed.data.sessionId;
    try {
      let validatedCwd: string | undefined;
      if (parsed.data.cwd) {
        validatedCwd = await validateBoundary(parsed.data.cwd);
      }
      if (runtimeParam !== undefined && !runtimeRegistry.has(runtimeParam)) {
        return problem(c, 'invalid_request', {
          detail: 'No agent program by that name runs here.',
        });
      }
      const scope = sessionId
        ? await commandChatScope(deps, honoRequestFacts(c), sessionId, validatedCwd, runtimeParam)
        : undefined;
      if (scope?.refusal) return sendProblem(c, scope.refusal.body);
      let runtime: AgentRuntime;
      if (scope?.runtime) {
        runtime = scope.runtime;
      } else if (runtimeParam !== undefined) {
        runtime = runtimeRegistry.get(runtimeParam);
      } else if (sessionId) {
        runtime = await runtimeRegistry.resolveForSession(sessionId);
      } else {
        // cold discovery: no session context (onboarding, first-run). A server
        // with no runtime registered (a hub) has no commands to offer.
        if (!runtimeRegistry.has(runtimeRegistry.getDefaultType())) {
          return c.json({ commands: [], lastScanned: new Date().toISOString(), nextCursor: null });
        }
        runtime = runtimeRegistry.getDefault();
      }
      // A failed read lists the folder's commands alone rather than none.
      const agentPath = sessionId
        ? await sessionAgentById(sessionId).catch(() => undefined)
        : undefined;
      // The list is bound to what it was read for, so a cursor from another folder,
      // chat or runtime is refused rather than read as a place in this one.
      const cwd = runtime.resolvePackageCommand ? scope?.directory : validatedCwd;
      const list = `commands:${runtime.type}:${cwd ?? ''}:${sessionId ?? ''}`;
      return await answerQueriedPage(c, parsed.data, {
        list,
        noun: 'commands',
        read: async () => {
          const { commands, ...alongside } = await runtime.getCommands(refresh, cwd, agentPath);
          return { rows: commands.map((command, index) => ({ command, index })), alongside };
        },
        keyOf: ({ command, index }) => [listPosition(index), command.fullCommand],
        show: ({ command }) => command,
      });
    } catch (err) {
      if (err instanceof BoundaryError) return boundaryProblem(c, err);
      logger.error('[commands] GET / failed', { err, cwd: parsed.data.cwd, sessionId });
      return problem(c, 'internal_error', { detail: 'Couldn’t list the commands. Try again.' });
    }
  });

  return router;
}

export default createCommandRoutes();

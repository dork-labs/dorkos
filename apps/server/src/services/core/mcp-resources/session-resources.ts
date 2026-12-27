/**
 * Registers the `dorkos://sessions` and `dorkos://sessions/{id}` MCP
 * resources against a live `McpServer` instance: the external `/mcp` server and
 * the in-session `dorkos` tool server alike (see `index.ts` in this directory).
 *
 * Mirrors `GET /api/sessions` (ADR-0310): sessions are aggregated across
 * every registered runtime via `aggregateSessionList`, degrading per
 * runtime instead of failing the whole read. Both resources are scoped to the
 * `projectDir` the caller supplies: the session's own working directory
 * in-session, and `deps.defaultCwd` on the external surface, which has no
 * per-request `cwd` parameter to key on and so reads the server's own default
 * project the same way `get_session_count`/`get_agent` do. Session content is
 * metadata only (id, title, runtime, cwd, updatedAt): transcripts and message
 * bodies are never included; a client that needs those still calls
 * `GET /api/sessions/:id/messages`.
 *
 * A seat-bound caller (a program key with `own` reach, or a peer on `/mcp`)
 * reads only the chats seated under it: the list leaves the rest out, and a
 * read of one answers exactly as a chat that does not exist (spec
 * `send-to-an-agent` §8.7).
 *
 * @module services/core/mcp-resources/session-resources
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { SessionSchema } from '@dorkos/shared/schemas';
import type { RuntimeRegistry } from '../runtime-registry.js';
import type { AgentToolDeps } from '../agent-tool-kit/agent-tool-kit.js';
import { aggregateSessionList } from '../../session/catalog/aggregate-session-list.js';
import {
  holdsSeat,
  seatedChats,
  type SeatScope,
} from '../../../lib/program-reach/program-reach.js';
import {
  firstVar,
  jsonResourceContents,
  resourceNotFound,
  resourceUnavailable,
} from './resource-helpers.js';

/**
 * Cheap, non-transcript per-session metadata — the shape of a
 * `dorkos://sessions/{id}` read and of every row in the `dorkos://sessions`
 * list. Deliberately narrower than `SessionSchema`: the external MCP surface
 * is metadata-only by design, so transcript-adjacent fields — above all
 * `lastMessagePreview`, which carries actual message text — are excluded.
 *
 * `account` is excluded too, and that is a decision rather than an oversight.
 * It is the absolute path of a Claude config directory, so publishing it would
 * tell every MCP client — including agents — how the operator's paying clients
 * are laid out on disk, to no benefit: nothing reachable through `/mcp` acts on
 * an account. The cockpit reads `account` from `GET /api/sessions`, which is the
 * operator's own surface. Add it here only with a consumer that needs it.
 */
const SessionResourceSchema = SessionSchema.pick({
  id: true,
  title: true,
  runtime: true,
  cwd: true,
  updatedAt: true,
});

/** `dorkos://sessions` list payload — metadata rows plus per-runtime degradation warnings. */
const SessionListResourceSchema = z.object({
  sessions: z.array(SessionResourceSchema),
  warnings: z
    .array(z.object({ runtime: z.string(), message: z.string() }))
    .optional()
    .describe('Present only when one or more runtimes failed or timed out during aggregation'),
});

/** Guard that returns the injected registry or throws a clear "not available" error. */
function requireRuntimeRegistry(deps: AgentToolDeps): RuntimeRegistry {
  if (!deps.runtimeRegistry) {
    resourceUnavailable('Runtime registry is not available.');
  }
  return deps.runtimeRegistry;
}

/**
 * Register `dorkos://sessions` and `dorkos://sessions/{id}` against `server`.
 *
 * @param server - The `McpServer` instance to register resources against.
 * @param deps - Shared MCP tool dependencies.
 * @param projectDir - Absolute directory the reads are scoped to.
 * @param seatScope - Whose seats bound the reads, for a seat-bound caller.
 */
export function registerSessionResources(
  server: McpServer,
  deps: AgentToolDeps,
  projectDir: string,
  seatScope?: SeatScope
): void {
  server.registerResource(
    'sessions',
    'dorkos://sessions',
    {
      title: 'Sessions',
      description:
        'Sessions across every registered runtime (claude-code, codex, opencode) in this project ' +
        'directory. Degrades per runtime: a backend that fails or times out contributes a warning ' +
        'instead of failing the whole read. Metadata only, no transcript or message content.',
      mimeType: 'application/json',
    },
    async () => {
      const registry = requireRuntimeRegistry(deps);
      const { sessions: all, warnings } = await aggregateSessionList({
        runtimes: registry.listRuntimes(),
        projectDir,
      });
      const seated =
        seatScope &&
        seatedChats(
          seatScope,
          all.map((session) => session.id)
        );
      const sessions = seated ? all.filter((session) => seated.has(session.id)) : all;
      return jsonResourceContents(
        'dorkos://sessions',
        SessionListResourceSchema.parse({
          sessions,
          ...(warnings.length > 0 && { warnings }),
        })
      );
    }
  );

  server.registerResource(
    'session',
    // `list: undefined` — `dorkos://sessions` above already enumerates every
    // valid id; re-enumerating them as individual template entries in
    // `resources/list` would be redundant. The template is reachable by any
    // client that already knows a session id.
    new ResourceTemplate('dorkos://sessions/{id}', { list: undefined }),
    {
      title: 'Session',
      description:
        'Metadata for a single session by id (id, title, runtime, cwd, updatedAt), not the ' +
        'transcript or message content. Resolved against this project directory.',
      mimeType: 'application/json',
    },
    async (uri, { id }) => {
      const registry = requireRuntimeRegistry(deps);
      const sessionId = firstVar(id);

      let session = null;
      // A chat outside a seat-bound caller's seats answers as one that does not exist.
      if (!seatScope || holdsSeat(seatScope, sessionId)) {
        try {
          const runtime = await registry.resolveForSession(sessionId);
          const internalId = runtime.getInternalSessionId(sessionId) ?? sessionId;
          session = await runtime.getSession(projectDir, internalId);
          if (session && !session.runtime) session.runtime = runtime.type;
        } catch {
          // Unregistered/unresolvable runtime for this id — treat the same as
          // "not found" rather than leaking the routing error.
          session = null;
        }
      }
      if (!session) resourceNotFound(`Session not found: ${sessionId}`);

      return jsonResourceContents(uri.toString(), SessionResourceSchema.parse(session));
    }
  );
}

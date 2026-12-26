/**
 * What `sessions.read_app_resource` does on this computer
 * (`POST /api/sessions/{sessionId}/mcp-app/resource` on the capability mount,
 * `runtime-doors/chat-doors/chat-app-resource-capability.ts`, DOR-4978): reads a `ui://`
 * MCP App resource (SEP-1865) for the client to render (ADR `260708-141143`,
 * spec `mcp-apps-host` §2.1).
 *
 * The browser never sees the MCP connection config: the client sends only
 * `{ serverName, uri }`, and the server resolves the resolved stdio/http config
 * from its own server-only cache. Authorization is enforced here — the URI must
 * use the `ui://` scheme and the server must be in the session's live MCP set —
 * before the {@link resolveAppResource} service opens its short-lived client.
 *
 * @module routes/session-mcp-app-resource-handler
 */
import type { McpAppResourceRequest, McpAppResourceResponse } from '@dorkos/shared/schemas';
import type { AppResourceRefusal } from '../services/core/runtime-doors/chat-doors/chat-app-resource-capability.js';
import { RuntimeNotRegisteredError, runtimeRegistry } from '../services/core/runtime-registry.js';
import { logger } from '../lib/logger.js';
import {
  AmbiguousSessionError,
  SessionDiscoveryUnavailableError,
} from '../services/session/resolution/session-lookup-error.js';
import { getOrCreateProjector } from '../services/session/index.js';
import {
  resolveAppResource,
  McpAppResourceError,
  UI_SCHEME,
  type McpAppResourceErrorCode,
} from '../services/mcp-apps/index.js';

/**
 * The refusal each resource error answers with. The error's own message names
 * the resource and its server, which an MCP server chooses, so it goes to the
 * log only.
 */
const RESOURCE_ERRORS = {
  INVALID_SCHEME: 'APP_ADDRESS_INVALID',
  UNSUPPORTED_MIME: 'APP_NOT_SHOWABLE',
  NOT_FOUND: 'APP_NOT_FOUND',
  READ_FAILED: 'APP_READ_FAILED',
} as const satisfies Record<McpAppResourceErrorCode, AppResourceRefusal>;

/** The chat's runtime, or the refusal the chain's error answer gave a lookup that failed. */
async function runtimeOf(sessionId: string) {
  try {
    return await runtimeRegistry.resolveForSession(sessionId);
  } catch (err) {
    if (err instanceof AmbiguousSessionError) return { refused: 'ambiguous' } as const;
    if (err instanceof SessionDiscoveryUnavailableError) {
      return { refused: 'history-unavailable' } as const;
    }
    if (err instanceof RuntimeNotRegisteredError) {
      return { refused: 'runtime-gone', runtime: err.runtime } as const;
    }
    throw err;
  }
}

/**
 * Read one app resource for a chat: the resource and its sandbox metadata, or
 * why not.
 *
 * @param sessionId - A chat id that parsed, which the caller may read.
 * @param request - Which server, and which resource.
 */
export async function readAppResource(sessionId: string, request: McpAppResourceRequest) {
  const { serverName, uri } = request;
  const refuse = (refused: AppResourceRefusal) => ({ refused });
  // Cheap early reject before any runtime work — the service re-checks too.
  if (!uri.startsWith(UI_SCHEME)) return refuse('APP_SCHEME_REQUIRED');

  const runtime = await runtimeOf(sessionId);
  if ('refused' in runtime) return runtime;
  if (!runtime.hasSession(sessionId)) return refuse('APP_CHAT_NOT_FOUND');

  // Server-authoritative cwd: the projector tracks the directory the session's
  // turns ran in. A tool_result carrying a ui:// URI implies a turn ran, so
  // this is set; a session with no turn yet has no MCP context to fetch from.
  const cwd = getOrCreateProjector(sessionId).cwd;
  if (!cwd) return refuse('APP_NO_SERVERS_YET');

  // Membership: the server must be in this cwd's live MCP set.
  const servers = runtime.getMcpStatus?.(cwd) ?? [];
  if (!servers.some((s) => s.name === serverName)) return refuse('APP_SERVER_NOT_FOUND');

  const connection = runtime.getMcpServerConfig?.(cwd, serverName);
  if (!connection) return refuse('APP_SERVER_NO_SETTINGS');

  try {
    const resource: McpAppResourceResponse = await resolveAppResource({
      serverName,
      uri,
      connection,
    });
    return resource;
  } catch (err) {
    if (!(err instanceof McpAppResourceError)) throw err;
    logger.warn('[POST /mcp-app/resource] read refused', {
      sessionId,
      serverName,
      uri,
      code: err.code,
      why: err.message,
    });
    return refuse(RESOURCE_ERRORS[err.code]);
  }
}

/**
 * Query keys for the permission model, in one place so every write can
 * invalidate every read it affects.
 *
 * @module entities/permissions/model/permission-keys
 */

/** Every permission query sits under this prefix. */
const PERMISSIONS_KEY = ['permissions'] as const;

/** The query keys the permission hooks read under. */
export const permissionKeys = {
  /** Everything permission-shaped. */
  all: PERMISSIONS_KEY,
  /** `GET /api/permissions`. */
  overview: () => [...PERMISSIONS_KEY, 'overview'] as const,
  /** `GET /api/agents/:agentId/permissions`. */
  agent: (agentId: string) => [...PERMISSIONS_KEY, 'agent', agentId] as const,
  /** `GET /api/agents/:agentId/level`. Under the prefix, so every permission write refreshes it. */
  level: (agentId: string) => [...PERMISSIONS_KEY, 'level', agentId] as const,
  /** `GET /api/permissions/outside-text`. */
  outsideText: () => [...PERMISSIONS_KEY, 'outside-text'] as const,
  /** `GET /api/agents/:agentId/permissions/outside-text`. */
  agentOutsideText: (agentId: string) => [...PERMISSIONS_KEY, 'outside-text', agentId] as const,
  /** `GET /api/permissions/history`, optionally for one agent. */
  history: (agentId?: string) => [...PERMISSIONS_KEY, 'history', agentId ?? 'all'] as const,
  /** `GET /api/permissions/owner-made`: the agents a person made. */
  ownerMade: () => [...PERMISSIONS_KEY, 'owner-made'] as const,
  /** `GET /api/permissions/trusted-sources`: the owner's trusted sources. */
  trustedSources: () => [...PERMISSIONS_KEY, 'trusted-sources'] as const,
  /** `GET /api/permissions/trusted-sources/mcp-candidates`: the MCP servers that can be trusted. */
  mcpTrustCandidates: () => [...PERMISSIONS_KEY, 'trusted-sources', 'mcp-candidates'] as const,
};

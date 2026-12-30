/**
 * One agent's permissions and the level it runs at, as the capabilities the
 * mount serves on `GET /api/agents/{agentId}/permissions` and
 * `GET /api/agents/{agentId}/level` (DOR-4978, ADR 261125-114705), the
 * permission history on `GET /api/permissions/history`, a page at a time
 * (DOR-4982), the default layer on `GET /api/permissions`, and the agents you
 * made on `GET /api/permissions/owner-made` (spec `fewer-asks` §7.3).
 *
 * All four are reads, `observe` with no permission area, like `list_my_permissions`:
 * a switch that blocked them would hide an agent's own settings from it and
 * stop nothing. Neither changes anything, so neither can raise any agent's
 * power; the change stays `PATCH /api/agents/:agentId/permissions`, a person's.
 *
 * **Every reader, as before.** Whoever could read the hand routes still can: a
 * person, a program with the API key, and an agent, its own or another's.
 * `GET /api/permissions` and its history already show every agent's settings,
 * and agents are trusted co-workers (`dorkos agent permissions <agent>` runs
 * from an agent's shell).
 *
 * **One exception: the trusted sources** (`GET /api/permissions/trusted-sources`, spec
 * `fewer-asks` §7.2). Only a person reads them (`http.audience: 'person'`), as on
 * `GET /api/mcp-servers`: an agent or a program holding a key is refused before the handler
 * runs, and there is no MCP tool. Like the add route beside it (`routes/permissions.ts`), it is
 * refused from the network. The config reads withhold the same list (`config-disclosure.ts`). The
 * MCP servers that can be trusted (`mcp-trust/trusted-mcp-candidates.ts`) are read behind the same bars.
 *
 * @module services/core/permissions/agent-permission-views
 */
import { z } from 'zod';
import {
  AgentLevelResponseSchema,
  AgentOutsideTextResponseSchema,
  AgentPermissionsResponseSchema,
  OwnerMadeListResponseSchema,
  OutsideTextResponseSchema,
  PermissionHistoryQuerySchema,
  PermissionsResponseSchema,
  PermissionHistoryResponseSchema,
  STRANGER_TURNS_WORD,
  TrustedSourceListResponseSchema,
  type AgentLevelResponse,
} from '@dorkos/shared/permissions';
import {
  defineCapability,
  invalidCursor,
  type CapabilityDomain,
  CapabilityToolError,
} from '../capabilities/capability-definition.js';
import { encodePageCursor, openPageCursor } from '../../../lib/paging/keyset-page.js';
import type { ActivityService } from '../../record/activity/activity-service.js';
import { PageQuerySchema } from '@dorkos/shared/paging';
import { listPermissionHistory } from './permission-history.js';
import { listOwnerMade } from './owner-made-writes.js';
import { PermissionError, type PermissionService } from './permission-service.js';
import { readAgentOutsideText, readOutsideTextOverview } from './outside-text-writes.js';
import { listTrustedSources, trustEndedAmong } from './trusted-source-writes.js';
import { viewMcpTrustCandidatesCapability } from './mcp-trust/trusted-mcp-candidates.js';
import { permissionWriteCapabilities } from './doors/permission-write-capabilities.js';

/** What the running server teaches these reads to read from. */
export interface AgentPermissionViews {
  /** The one owner of every permission read and write. */
  permissions: Pick<PermissionService, 'getAgent' | 'getOverview'>;
  /** The level an agent runs at (`agent-level.ts`); `null` for an id no agent has. */
  readLevel: (agentId: string) => Promise<AgentLevelResponse | null>;
  /** The Activity log the permission history is read from. */
  activity: Pick<ActivityService, 'list'>;
}

let views: AgentPermissionViews | undefined;

/**
 * Teach `permissions.view_agent` and `permissions.view_agent_level` where to read.
 *
 * @param next - The readers, or `undefined` at shutdown.
 */
export function setAgentPermissionViews(next: AgentPermissionViews | undefined): void {
  views = next;
}

/** The tool code an id no agent has answers with: `404 agent_not_found`. */
const UNKNOWN_AGENT_CODE = 'PERMISSIONS_UNKNOWN_AGENT';

/** The agent a path names. */
const AgentIdInput = z.object({
  id: z.string().min(1).max(200).describe('The agent’s id.'),
});

/** Why these reads have no permission area. */
const READ_NOTE = 'reading permissions changes nothing; the settings page shows every agent’s';

/** No agent with that id. */
function unknownAgent(): CapabilityToolError {
  return new CapabilityToolError({
    code: UNKNOWN_AGENT_CODE,
    error: 'No agent with that id.',
  });
}

/** The readers, or a refusal while boot has not handed them over. */
function wiredViews(): AgentPermissionViews {
  if (views) return views;
  throw new CapabilityToolError({ code: 'NOT_READY', error: 'DorkOS is still starting.' });
}

/** `permissions.view_agent`: one agent's permissions, where each came from. */
const viewAgentPermissionsCapability = defineCapability({
  id: 'permissions.view_agent',
  title: 'Read one agent’s permissions',
  description:
    'The agent’s resolved state per area and per action, where each came from, and what it ' +
    'would be without the agent’s own settings.',
  tier: 'observe',
  area: null,
  areaNote: READ_NOTE,
  input: AgentIdInput,
  output: AgentPermissionsResponseSchema,
  surfaces: {
    http: { method: 'get', path: '/api/agents/{agentId}/permissions', params: { agentId: 'id' } },
  },
  invoke: async (_deps, { id }) => {
    const wired = wiredViews();
    try {
      return await wired.permissions.getAgent(id);
    } catch (err) {
      if (err instanceof PermissionError && err.code === 'UNKNOWN_AGENT') throw unknownAgent();
      throw err;
    }
  },
});

/** `permissions.view_agent_level`: the Files & commands level an agent starts at. */
const viewAgentLevelCapability = defineCapability({
  id: 'permissions.view_agent_level',
  title: 'Read the level an agent runs at',
  description:
    'The Files & commands level a new chat of this agent starts at, before any per-chat limit, ' +
    'the level its runtime’s agents get by default, and whether a person’s setting holds it ' +
    'lower.',
  tier: 'observe',
  area: null,
  areaNote: READ_NOTE,
  input: AgentIdInput,
  output: AgentLevelResponseSchema,
  surfaces: {
    http: { method: 'get', path: '/api/agents/{agentId}/level', params: { agentId: 'id' } },
  },
  invoke: async (_deps, { id }) => {
    const wired = wiredViews();
    const level = await wired.readLevel(id);
    if (!level) throw unknownAgent();
    return level;
  },
});

/**
 * The list the history's cursors are bound to. Plain, not sealed: every reader
 * of the history reads the same rows.
 */
const HISTORY_LIST = 'permission-history';

/** `permissions.view_history`: every permission change, newest first, a page at a time. */
const viewPermissionHistoryCapability = defineCapability({
  id: 'permissions.view_history',
  title: 'Read the permission history',
  description:
    'Every permission change, newest first, with who made it and whether it has an Undo. ' +
    'With agentId, the changes that touched that agent, bulk changes included. It comes a ' +
    'page at a time (limit, at most 200): pass nextCursor back as cursor for the next page; ' +
    'nextCursor is null on the last one.',
  tier: 'observe',
  area: null,
  areaNote: READ_NOTE,
  input: PermissionHistoryQuerySchema,
  output: PermissionHistoryResponseSchema,
  surfaces: { http: { method: 'get', path: '/api/permissions/history' } },
  invoke: async (_deps, { agentId, cursor, limit }) => {
    const after = cursor && openPageCursor(HISTORY_LIST, cursor, invalidCursor);
    const page = await listPermissionHistory(wiredViews().activity, {
      limit,
      ...(agentId ? { agentId } : {}),
      ...(after ? { after: { at: after[0], id: after[1] } } : {}),
    });
    const last = page.entries.at(-1);
    return {
      entries: page.entries,
      nextCursor:
        page.more && last ? encodePageCursor(HISTORY_LIST, [last.occurredAt, last.id]) : null,
    };
  },
});

/** The list the owner-made list's cursors are bound to. */
const OWNER_MADE_LIST = 'owner-made-agents';

/** `permissions.list_owner_made`: the agents you made (spec `fewer-asks` §7.3), a page at a time. */
const listOwnerMadeCapability = defineCapability({
  id: 'permissions.list_owner_made',
  title: 'List the agents you made',
  description:
    'Every registered agent by id, where the server recorded it came from (made here, a ' +
    'package by name, a folder, or DorkBot), whether it counts as made by the owner now, the ' +
    'person’s own mark, and whether a mark stopped counting because the agent moved. ' +
    'askPerson says whether to ask, once, which of them the person made, judged over every ' +
    'agent. It comes a page at a time (limit, at most 200): pass nextCursor back as cursor; ' +
    'nextCursor is null on the last one. Only a person changes a mark.',
  tier: 'observe',
  area: null,
  areaNote: READ_NOTE,
  input: PageQuerySchema,
  output: OwnerMadeListResponseSchema,
  surfaces: { http: { method: 'get', path: '/api/permissions/owner-made' } },
  invoke: async (_deps, { cursor, limit }) => {
    const after = cursor && openPageCursor(OWNER_MADE_LIST, cursor, invalidCursor);
    // The list is keyed by agent id alone, carried in both halves of the key.
    const page = await listOwnerMade({ limit, ...(after ? { cursor: after[1] } : {}) });
    const next = page.nextCursor;
    return {
      ...page,
      nextCursor: next ? encodePageCursor(OWNER_MADE_LIST, [next, next]) : null,
    };
  },
});

/** `permissions.get`: what agents may do by default, and who is set differently. */
const viewPermissionsCapability = defineCapability({
  id: 'permissions.get',
  title: 'Read what agents may do by default',
  description:
    'The preset, the changes a person made on top of it, every area with its actions and the ' +
    'state each resolves to for everyone, and the agents that are set differently.',
  tier: 'observe',
  area: null,
  areaNote: READ_NOTE,
  input: z.object({}),
  output: PermissionsResponseSchema,
  surfaces: { http: { method: 'get', path: '/api/permissions' } },
  invoke: async () => wiredViews().permissions.getOverview(),
});

/** `permissions.view_outside_text`: the Outside text stop everyone has (spec `fewer-asks` §7.1). */
const viewOutsideTextCapability = defineCapability({
  id: 'permissions.view_outside_text',
  title: 'Read the Outside text setting',
  description:
    'What a read of text DorkOS can’t vouch for does to an agent’s turn, for everyone: Ask ' +
    'first (it is held), Flag only or Don’t ask (recorded, nothing held). Counts the agents ' +
    `set differently. ${STRANGER_TURNS_WORD} always ask first.`,
  tier: 'observe',
  area: null,
  areaNote: READ_NOTE,
  input: z.object({}),
  output: OutsideTextResponseSchema,
  surfaces: { http: { method: 'get', path: '/api/permissions/outside-text' } },
  invoke: async () => {
    wiredViews();
    return readOutsideTextOverview();
  },
});

/** `permissions.view_agent_outside_text`: one agent's Outside text stop and where it came from. */
const viewAgentOutsideTextCapability = defineCapability({
  id: 'permissions.view_agent_outside_text',
  title: 'Read one agent’s Outside text setting',
  description:
    'The Outside text stop this agent’s reads follow, its own stop if a person set one, what it ' +
    'would inherit, and whether the owner made it: an agent they didn’t make inherits Ask.',
  tier: 'observe',
  area: null,
  areaNote: READ_NOTE,
  input: AgentIdInput,
  output: AgentOutsideTextResponseSchema,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/agents/{agentId}/permissions/outside-text',
      params: { agentId: 'id' },
    },
  },
  invoke: async (_deps, { id }) => {
    wiredViews();
    try {
      return readAgentOutsideText(id);
    } catch (err) {
      if (err instanceof PermissionError && err.code === 'UNKNOWN_AGENT') throw unknownAgent();
      throw err;
    }
  },
});

/** The list the trusted sources' cursors are bound to. */
const TRUSTED_SOURCE_LIST = 'permission-trusted-sources';

/** The tool code a read of the trusted sources from the network is refused with. */
const TRUSTED_SOURCES_NOT_FROM_NETWORK_CODE = 'PERMISSIONS_TRUSTED_SOURCES_NOT_FROM_NETWORK';

/** What that refusal says, on every surface. */
const TRUSTED_SOURCES_NOT_FROM_NETWORK = 'Trusted sources show only at this computer.';

/** `permissions.view_trusted_sources`: the owner's trusted sources, for a person only. */
const viewTrustedSourcesCapability = defineCapability({
  id: 'permissions.view_trusted_sources',
  title: 'Read the trusted sources',
  description:
    'Every place the owner trusts, oldest added first: a connected account, a host ' +
    '(optionally one owner or repo on it), a folder on this computer, or an MCP server bound to ' +
    'the endpoint it was added with (a fingerprint only). A read from one does ' +
    'not mark the turn of an agent the owner made, except the entries named in trustEnded: ' +
    'agents changed that app without asking. It comes a page at a time (limit, at most ' +
    '200): pass nextCursor back as cursor; nextCursor is null on the last one. Only a person, ' +
    'at this computer: an agent or a program holding a key is refused.',
  tier: 'observe',
  area: null,
  areaNote: 'a person’s own list, read on the Permissions page; no agent reads it',
  input: PageQuerySchema,
  output: TrustedSourceListResponseSchema,
  httpErrors: {
    403: {
      description:
        '`person_only`: an agent or a program holding a key. `not_from_network`: asked from ' +
        'your network; the list is read only at this computer.',
      says: {
        [TRUSTED_SOURCES_NOT_FROM_NETWORK_CODE]: {
          code: 'not_from_network',
          detail: TRUSTED_SOURCES_NOT_FROM_NETWORK,
        },
      },
    },
  },
  surfaces: {
    http: { method: 'get', path: '/api/permissions/trusted-sources', audience: 'person' },
  },
  invoke: async (_deps, { cursor, limit }, context) => {
    // The add route's own network rule, kept on the read: only at this computer. No request
    // facts (no HTTP door) is refused too.
    if (!context.request || context.request.fromNetwork) {
      throw new CapabilityToolError({
        code: TRUSTED_SOURCES_NOT_FROM_NETWORK_CODE,
        error: TRUSTED_SOURCES_NOT_FROM_NETWORK,
      });
    }
    wiredViews();
    const after = cursor && openPageCursor(TRUSTED_SOURCE_LIST, cursor, invalidCursor);
    // Keyset by when each was added, then id: an Undo puts an entry back with its old time.
    const ordered = listTrustedSources().sort(
      (a, b) => a.addedAt.localeCompare(b.addedAt) || a.id.localeCompare(b.id)
    );
    const rest = after
      ? ordered.filter((entry) => {
          const byTime = entry.addedAt.localeCompare(after[0]);
          return byTime > 0 || (byTime === 0 && entry.id.localeCompare(after[1]) > 0);
        })
      : ordered;
    const page = rest.slice(0, limit);
    const last = page.at(-1);
    return {
      trustedSources: page,
      trustEnded: trustEndedAmong(page),
      nextCursor:
        rest.length > limit && last
          ? encodePageCursor(TRUSTED_SOURCE_LIST, [last.addedAt, last.id])
          : null,
    };
  },
});

/** The permission reads the app's Permissions and profile pages make, and three of its writes. */
export const permissionViewsDomain: CapabilityDomain = {
  name: 'permissions',
  capabilities: [
    viewPermissionsCapability,
    viewAgentPermissionsCapability,
    viewAgentLevelCapability,
    viewPermissionHistoryCapability,
    listOwnerMadeCapability,
    viewOutsideTextCapability,
    viewAgentOutsideTextCapability,
    viewTrustedSourcesCapability,
    viewMcpTrustCandidatesCapability,
    ...permissionWriteCapabilities,
  ],
};

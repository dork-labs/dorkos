/**
 * The workspace reads and the pin as capabilities (DOR-84, ADR 261123-170830),
 * served by the capability mount on `/api/workspaces/*` and reachable by
 * agents through `dorkos call`.
 *
 * The port block of the workspace a folder is in is one too (`workspaces.read_ports`),
 * and so are reading one workspace by its id (`workspaces.get`) and finding the
 * one that holds a path (`workspaces.lookup`). The mount registers its literal
 * paths before `GET /api/workspaces/{id}`, so `/lookup` and `/disk-checkouts`
 * are never read as an id.
 *
 * Making and removing a workspace stay hand routes (`routes/workspaces.ts`)
 * until DOR-5540: their confirm must run exactly what the ask worked out (the
 * reviewed setup or removal commands), and an agent gets an approval card for
 * it, which the mount's confirm does not do yet.
 *
 * @module services/workspace/workspace-capabilities
 */
import { z } from 'zod';
import { WorkspaceSchema, WorktreeScanResultSchema, derivePorts } from '@dorkos/shared/workspace';
import { PageQuerySchema, nextCursorOutput } from '@dorkos/shared/paging';

import { logger } from '../../lib/logger.js';
import { assertPageCursor, pageInOwnOrder } from '../../lib/paging/keyset-page.js';
import { readerFor } from '../record/audit/audit-capabilities.js';
import { auditTrail } from '../record/audit/audit-trail.js';
import { readableSessionIds } from '../record/audit/session-visibility.js';
import {
  CapabilityToolError,
  defineCapability,
  invalidCursor,
  type CapabilityDomain,
} from '../core/capabilities/capability-definition.js';
import { getWorkspaceManager, getWorkspaceRoot, scanWorktrees } from './index.js';

/** `workspaces.list`: every workspace, or one project's, with the chats in each. */
export const workspacesListCapability = defineCapability({
  id: 'workspaces.list',
  title: 'List workspaces',
  description:
    'Every workspace DorkOS made (a checkout of a project kept apart for one piece of work), ' +
    'with the chats attached to each that the caller may read. Pass `projectKey` to list ' +
    'one project’s.',
  tier: 'observe',
  area: null,
  areaNote: 'reading',
  input: z.object({ projectKey: z.string().optional() }),
  // Documented as unknown until the list pages by cursor (the API lint's list rule).
  output: z.unknown(),
  surfaces: { http: { method: 'get', path: '/api/workspaces' } },
  invoke: async (_deps, input, context) => {
    const workspaces = await getWorkspaceManager().list({ projectKey: input.projectKey });
    // A person's own chat is theirs (spec `audit-trail` §3.4): an agent never
    // learns its id or title from the chats attached to a workspace.
    const reader = readerFor({ accounts: auditTrail()?.accounts }, context);
    const readable = readableSessionIds(
      reader,
      workspaces.flatMap((workspace) => workspace.sessions.map((s) => s.sessionId))
    );
    return {
      workspaces: workspaces.map((workspace) => ({
        ...workspace,
        sessions: workspace.sessions.filter((s) => readable.has(s.sessionId)),
      })),
    };
  },
});

/**
 * Read the workspace records, answering the hand routes' `500 internal_error`
 * for any failure (`WORKSPACE_READ_FAILED`), with the line they logged.
 */
async function readWorkspaces<T>(
  route: string,
  read: (manager: ReturnType<typeof getWorkspaceManager>) => Promise<T>
): Promise<T> {
  try {
    return await read(getWorkspaceManager());
  } catch (err) {
    logger.error(`[workspaces] ${route} failed`, { err });
    throw new CapabilityToolError({ error: 'failed', code: 'WORKSPACE_READ_FAILED' });
  }
}

/**
 * `workspaces.get`: one workspace by its id. Its answer names no chat, so every
 * caller reads the same thing, as the hand route let them.
 */
export const workspacesGetCapability = defineCapability({
  id: 'workspaces.get',
  title: 'Read one workspace',
  description:
    'One workspace DorkOS made, by its id: its project, branch, folder, ports and status. ' +
    'Changes nothing. `404` when no workspace has that id.',
  tier: 'observe',
  area: null,
  areaNote: 'reading',
  input: z.object({ id: z.string().describe('The workspace’s id.') }),
  output: WorkspaceSchema,
  httpErrors: {
    404: { description: '`not_found`: no workspace has that id.' },
  },
  // Stable, as the hand route's group promised.
  surfaces: { http: { method: 'get', path: '/api/workspaces/{id}', stability: 'stable' } },
  invoke: async (_deps, { id }) => {
    const workspace = await readWorkspaces('GET /:id', (manager) => manager.get(id));
    if (!workspace) {
      throw new CapabilityToolError({
        error: 'No workspace with that id.',
        code: 'WORKSPACE_NOT_FOUND',
      });
    }
    return workspace;
  },
});

/** `workspaces.lookup`: the workspace whose folder holds a path, or `null`. */
export const workspacesLookupCapability = defineCapability({
  id: 'workspaces.lookup',
  title: 'Find the workspace that holds a path',
  description:
    'The workspace whose folder holds an absolute `path`, such as a chat’s folder, or ' +
    '`workspace: null` when none does. Changes nothing.',
  tier: 'observe',
  area: null,
  areaNote: 'reading',
  input: z.object({ path: z.string().min(1).describe('An absolute path.') }),
  output: z.object({ workspace: WorkspaceSchema.nullable() }),
  // Stable, as the hand route's group promised.
  surfaces: { http: { method: 'get', path: '/api/workspaces/lookup', stability: 'stable' } },
  invoke: async (_deps, { path }) => ({
    workspace: await readWorkspaces('GET /lookup', (manager) => manager.resolveByPath(path)),
  }),
});

/** The scan's list name, bound into its cursors. */
const SCAN_LIST = 'workspaces:disk-checkouts';

/** `workspaces.scan`: the real checkouts on disk under the workspace root. */
export const workspacesScanCapability = defineCapability({
  id: 'workspaces.scan',
  title: 'List the real checkouts on disk',
  description:
    'Scan the workspace root and report every git checkout there: branch, uncommitted ' +
    'changes, ahead/behind and last commit. Writes to none of them. A checkout git cannot ' +
    'describe is reported with `readable: false` rather than left out. A page at a time, in ' +
    'the scan’s order (newest commit first within each project): pass `nextCursor` back as ' +
    '`cursor` for the next page. Each page scans again, so a checkout made or removed while ' +
    'paging can repeat or be missed; `root` and `warnings` ride every page.',
  tier: 'observe',
  area: null,
  areaNote: 'reading',
  input: PageQuerySchema,
  output: WorktreeScanResultSchema.extend({ nextCursor: nextCursorOutput }),
  surfaces: { http: { method: 'get', path: '/api/workspaces/disk-checkouts' } },
  invoke: async (_deps, input) => {
    // A scan runs git in every checkout, so a cursor this list did not give is
    // refused before it starts. Every reader sees the same disk: a plain cursor.
    assertPageCursor(SCAN_LIST, input.cursor, invalidCursor);
    const { worktrees, ...alongside } = await scanWorktrees(getWorkspaceRoot());
    const page = pageInOwnOrder(SCAN_LIST, worktrees, (entry) => entry.path, input, invalidCursor);
    return { ...alongside, worktrees: page.items, nextCursor: page.nextCursor };
  },
});

/** `workspaces.pin`: keep a workspace at the top of the list, or stop. */
export const workspacesPinCapability = defineCapability({
  id: 'workspaces.pin',
  title: 'Pin a workspace',
  description:
    'Pin a workspace so it stays at the top of the list (`pinned: true`), or unpin it. ' +
    'Changes nothing on disk.',
  // A person's display preference that changes no file and no power, so it is
  // allowed from the network like a read cursor (`network-level-census.test.ts`), and
  // only a person sets it.
  tier: 'observe',
  area: null,
  areaNote: 'a person’s display preference; agents are refused',
  input: z.object({ id: z.string(), pinned: z.boolean() }),
  output: WorkspaceSchema,
  surfaces: { http: { method: 'post', path: '/api/workspaces/{id}/pin', audience: 'person' } },
  invoke: async (_deps, input) => {
    try {
      return await getWorkspaceManager().setPinned(input.id, input.pinned);
    } catch (err) {
      logger.error('[workspaces] pin failed', { err });
      throw new CapabilityToolError({
        error: 'No workspace with that id.',
        code: 'WORKSPACE_NOT_FOUND',
      });
    }
  },
});

/** `workspaces.read_ports`: the dev ports of the managed workspace a folder is in. */
export const workspacesReadPortsCapability = defineCapability({
  id: 'workspaces.read_ports',
  title: 'Read a workspace’s dev ports',
  description:
    'The three dev ports (`DORKOS_PORT`, `VITE_PORT`, `SITE_PORT`) of the managed workspace ' +
    'that holds `path`. Changes nothing. `404` when the folder is in no managed workspace.',
  // A POST that changes nothing, as its hand route was: `act` so a network sign-in keeps the
  // hand route's reach through its declared mode (`network-reach.baseline.json`).
  tier: 'act',
  area: null,
  areaNote: 'a read of the ports a workspace was given, which opens nothing',
  input: z.object({ path: z.string().min(1).describe('A folder inside the workspace.') }),
  output: z.object({
    DORKOS_PORT: z.number().int(),
    VITE_PORT: z.number().int(),
    SITE_PORT: z.number().int(),
  }),
  httpErrors: {
    404: { description: '`not_found`: the folder is in no managed workspace.' },
  },
  surfaces: { http: { method: 'post', path: '/api/workspaces/ports' } },
  network: 'handler-rules',
  invoke: async (_deps, { path }) => {
    let workspace;
    try {
      workspace = await getWorkspaceManager().resolveByPath(path);
    } catch (err) {
      // The hand route's answer for any failure: `500 internal_error`.
      logger.error('[workspaces] POST /ports failed', { err });
      throw new CapabilityToolError({ error: 'failed', code: 'WORKSPACE_PORTS_FAILED' });
    }
    if (!workspace) {
      throw new CapabilityToolError({
        error: 'That path isn’t inside a managed workspace.',
        code: 'WORKSPACE_NOT_MANAGED',
      });
    }
    return derivePorts(workspace.portBase);
  },
});

/** The workspace reads and the pin; on every server, as the workspace routes are. */
export const workspacesDomain: CapabilityDomain = {
  name: 'workspaces',
  capabilities: [
    workspacesListCapability,
    workspacesGetCapability,
    workspacesLookupCapability,
    workspacesScanCapability,
    workspacesPinCapability,
    workspacesReadPortsCapability,
  ],
};

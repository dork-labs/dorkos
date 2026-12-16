/**
 * A person's doors to an agent's memory tidy: what it did, its setting, tidy now and Undo.
 *
 * **A person's only** (`http.audience: 'person'`, no MCP surface). Undo puts an
 * agent's memory back to a snapshot the server keeps outside the agent's own
 * folder (DOR-4312), and an agent gets no tool to do that. Whether an agent is
 * tidied is a person's setting too (`memory.tidy_mode`), kept in the server's own data folder.
 *
 * @module server/services/memory/tidy/tidy-capabilities
 */
import { z } from 'zod';
import { undoMemorySnapshot } from '@dorkos/memory';
import {
  MEMORY_TIDY_RUNS_PAGE_MAX,
  MemoryTidyModeSchema,
  MemoryTidyRunsPageSchema,
  MemoryTidyStatusSchema,
  fullnessPercent,
} from '@dorkos/shared/memory-tidy';
import { MEMORY_MAX_CHARS } from '@dorkos/shared/convention-files';
import { pageCursorInput } from '@dorkos/shared/paging';

import {
  defineCapability,
  invalidCursor,
  type CapabilityDeps,
  CapabilityToolError,
} from '../../core/capabilities/capability-definition.js';
import { keysetPage } from '../../../lib/paging/keyset-page.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import { getMemoryProvider } from '../index.js';
import { listTidyRuns, markTidyRunUndone } from './tidy-run.js';
import { memoryHistoryDir, writeTidyMode } from './tidy-requests.js';
import type { MemoryTidyService, TidyServiceAgent } from './tidy-service.js';

/** What the tidy doors read from the composition root. */
export interface MemoryTidyDeps {
  service: MemoryTidyService;
  agentById(agentId: string): TidyServiceAgent | undefined;
}

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The memory tidy, once it has started. */
    memoryTidyDeps?: MemoryTidyDeps;
  }
}

/** The tool code an unknown agent answers with: `404 not_found`. */
const AGENT_NOT_FOUND = 'AGENT_NOT_FOUND';

/** The agent a request names, or a 404. */
function agentOf(
  deps: CapabilityDeps,
  agentId: string
): { tidy: MemoryTidyDeps; agent: TidyServiceAgent } {
  const tidy = deps.memoryTidyDeps;
  if (!tidy) throw new Error('The memory tidy is not wired on this server.');
  const agent = tidy.agentById(agentId);
  if (!agent)
    throw new CapabilityToolError({ code: AGENT_NOT_FOUND, error: 'No agent with that id.' });
  return { tidy, agent };
}

/** The agent a request names. */
const AgentInput = z.object({ agentId: z.string().min(1).max(200) });

/**
 * Refuse a write from a device on the network the owner did not let run agents
 * (`network: 'person-held'`): it proves no owner, and these writes need one.
 */
function refuseHeldNetwork(context: CapabilityHandlerContext): void {
  if (context.request?.heldNetworkOwner) {
    throw new CapabilityToolError({
      code: 'OWNER_ONLY',
      error: 'Only the owner can change an agent’s memory tidy from this device.',
    });
  }
}

/** `memory.tidy_status`: how full the agent's memory is, its setting, and whether a tidy waits. */
const tidyStatusCapability = defineCapability({
  id: 'memory.tidy_status',
  title: 'See an agent’s memory tidy',
  description: 'How full an agent’s memory is, its tidy setting, and whether a tidy is queued.',
  tier: 'observe',
  area: null,
  areaNote: 'a person’s door to an agent’s memory',
  input: AgentInput,
  output: MemoryTidyStatusSchema,
  surfaces: {
    http: { method: 'get', path: '/api/agents/{agentId}/memory-tidy', audience: 'person' },
  },
  invoke: async (deps, { agentId }) => {
    const { tidy, agent } = agentOf(deps, agentId);
    const ref = { agentId: agent.id, agentPath: agent.path };
    const memory = await getMemoryProvider().getSnapshot(ref);
    const inbox = await getMemoryProvider()
      .readNote(ref, 'inbox')
      .catch(() => null);
    const inboxNotes =
      inbox?.status === 'present'
        ? inbox.content.split('\n').filter((line) => line.startsWith('- ')).length
        : 0;
    return {
      ...tidy.service.modeOf(agent),
      fullness: fullnessPercent(
        memory.status === 'present' ? memory.content.length : 0,
        MEMORY_MAX_CHARS
      ),
      inboxNotes,
      lastTidiedAt:
        (await listTidyRuns(agent.path)).find((run) => run.outcome === 'tidied')?.at ?? null,
      queued: tidy.service.isPending(agent.path),
      supported: agent.runtime === 'claude-code',
    };
  },
});

/** `memory.tidy_runs`: the agent's past tidies, newest first, a page at a time. */
const tidyRunsCapability = defineCapability({
  id: 'memory.tidy_runs',
  title: 'List an agent’s memory tidies',
  description:
    'An agent’s past memory tidies, newest first, a page at a time. Only the newest tidy ' +
    'that changed the memory can be undone.',
  tier: 'observe',
  area: null,
  areaNote: 'a person’s door to an agent’s memory',
  input: AgentInput.extend({
    cursor: pageCursorInput,
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(MEMORY_TIDY_RUNS_PAGE_MAX)
      .default(10)
      .describe(`How many this page holds, 1 to ${MEMORY_TIDY_RUNS_PAGE_MAX}.`),
  }),
  output: MemoryTidyRunsPageSchema,
  surfaces: {
    http: { method: 'get', path: '/api/agents/{agentId}/memory-tidy/runs', audience: 'person' },
  },
  invoke: async (deps, { agentId, cursor, limit }) => {
    const { agent } = agentOf(deps, agentId);
    const runs = await listTidyRuns(agent.path);
    // The newest tidied run is the only one Undo may put back, judged on the whole list.
    const newestTidied = runs.findIndex((r) => r.outcome === 'tidied');
    const shown = runs.map(({ snapshotId: _snapshot, ...run }, index) => ({
      ...run,
      undoable: run.undoable && newestTidied === index,
    }));
    const page = keysetPage(
      `memory-tidy-runs:${agent.id}`,
      shown,
      (run) => [run.at, run.id],
      { cursor, limit: Number(limit ?? 10) },
      invalidCursor
    );
    return { runs: page.items, nextCursor: page.nextCursor };
  },
});

/** `memory.tidy_now`: queue a tidy of this agent's memory now. */
const tidyNowCapability = defineCapability({
  id: 'memory.tidy_now',
  title: 'Tidy an agent’s memory now',
  description: 'Queue a tidy of an agent’s memory. It runs once the agent has no turn going.',
  tier: 'act',
  area: null,
  areaNote: 'a person’s door to an agent’s memory',
  network: 'person-held',
  input: AgentInput,
  output: z.object({ queued: z.boolean() }),
  surfaces: {
    http: { method: 'post', path: '/api/agents/{agentId}/memory-tidy/runs', audience: 'person' },
  },
  invoke: async (deps, { agentId }, context) => {
    refuseHeldNetwork(context);
    const { tidy, agent } = agentOf(deps, agentId);
    // `request` is true only for a tidy that writes; a dry run is queued all the same.
    const accepted = tidy.service.request(agent.path, 'manual');
    return { queued: accepted || tidy.service.isPending(agent.path) };
  },
});

/** The refusal for an Undo that cannot run: already done, not the newest, or one already going. */
const notUndoable = () =>
  new CapabilityToolError({
    code: 'TIDY_NOT_UNDOABLE',
    error: 'Only the most recent tidy can be undone, once.',
  });

/** Undos in flight, by agent, so two at once cannot both put the memory back. */
const undoing = new Map<string, Promise<void>>();

/** Whether the snapshot itself says it cannot be undone (already undone, or gone). */
function isSnapshotRefusal(err: unknown): boolean {
  if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return true;
  return err instanceof Error && err.message === 'This change cannot be undone.';
}

/** Put back one run's snapshot and mark it undone. */
async function undoRun(agentPath: string, runId: string): Promise<void> {
  const runs = await listTidyRuns(agentPath);
  const newest = runs.find((run) => run.outcome === 'tidied');
  if (!newest || newest.id !== runId || !newest.snapshotId || !newest.undoable) {
    throw notUndoable();
  }
  try {
    await undoMemorySnapshot(agentPath, memoryHistoryDir(agentPath), newest.snapshotId);
  } catch (err) {
    if (isSnapshotRefusal(err)) throw notUndoable();
    throw err;
  }
  await markTidyRunUndone(agentPath, runId);
}

/** `memory.tidy_undo`: put an agent's memory back to before its last tidy. */
const tidyUndoCapability = defineCapability({
  id: 'memory.tidy_undo',
  title: 'Undo an agent’s last memory tidy',
  description:
    'Put an agent’s memory back to how it was before its last tidy, keeping notes saved since.',
  tier: 'act',
  area: null,
  areaNote: 'a person’s door to an agent’s memory',
  network: 'person-held',
  input: AgentInput.extend({ runId: z.string().min(1).max(100) }),
  output: z.object({ undone: z.boolean() }),
  // The person sees why, not the generic refusal.
  httpErrors: {
    400: {
      description: '`invalid_request`: the run is not the newest tidy, or it was already undone.',
      says: {
        TIDY_NOT_UNDOABLE: {
          code: 'invalid_request',
          detail: 'Only the most recent tidy can be undone, once.',
        },
      },
    },
  },
  surfaces: {
    http: {
      method: 'post',
      path: '/api/agents/{agentId}/memory-tidy/restores',
      audience: 'person',
    },
  },
  invoke: async (deps, { agentId, runId }, context) => {
    refuseHeldNetwork(context);
    const { agent } = agentOf(deps, agentId);
    // A second Undo while the first runs would read the run as still undoable.
    if (undoing.has(agent.path)) throw notUndoable();
    const pending = undoRun(agent.path, runId);
    undoing.set(agent.path, pending);
    try {
      await pending;
    } finally {
      undoing.delete(agent.path);
    }
    return { undone: true };
  },
});

/** `memory.tidy_mode`: a person sets how an agent's memory is tidied. */
const tidyModeCapability = defineCapability({
  id: 'memory.tidy_mode',
  title: 'Set how an agent’s memory is tidied',
  description: 'Tidy an agent’s memory automatically, plan without changing anything, or never.',
  tier: 'act',
  area: null,
  areaNote: 'a person’s door to an agent’s memory',
  network: 'person-held',
  input: AgentInput.extend({
    mode: z.union([MemoryTidyModeSchema, z.literal('default')]),
  }),
  output: z.object({ mode: MemoryTidyModeSchema, inherited: z.boolean() }),
  surfaces: {
    http: { method: 'post', path: '/api/agents/{agentId}/memory-tidy/mode', audience: 'person' },
  },
  invoke: async (deps, { agentId, mode }, context) => {
    refuseHeldNetwork(context);
    const { tidy, agent } = agentOf(deps, agentId);
    writeTidyMode(agent.path, mode === 'default' ? null : mode);
    const next = mode === 'default' ? { ...agent, mode: undefined } : { ...agent, mode };
    return tidy.service.modeOf(next);
  },
});

/** The five tidy doors, for the memory domain. */
export const tidyCapabilities = [
  tidyStatusCapability,
  tidyRunsCapability,
  tidyNowCapability,
  tidyUndoCapability,
  tidyModeCapability,
];

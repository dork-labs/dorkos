/**
 * One chat whose agent's helpers call DorkOS tools through the tools port
 * (spec `computer-side-starts-alone` §5.1, C11-3): a real in-session server kept
 * across turns as a warm process keeps it, the real helper hook and `_meta`
 * join, the real run record with its frozen levels, the real audit log, and
 * turns run through the dispatcher's own `withRunTurn`, whose tap registers the
 * helper from its `background_task_started` as production does.
 */
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { eq, roomSessions, sessionMetadata, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { noopLogger } from '@dorkos/shared/logger';
import type { TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import type { AuditEvent } from '@dorkos/shared/audit-schemas';
import { levelOfMode } from '@dorkos/shared/permission-semantics';
import type { StreamEvent } from '@dorkos/shared/types';
import {
  composeRegistry,
  defineCapability,
  type CapabilityHandlerContext,
} from '../../../services/core/capabilities/index.js';
import type { AgentToolDeps } from '../../../services/core/agent-tool-kit/agent-tool-kit.js';
import { AccountIds } from '../../../services/record/audit/account-ids.js';
import { AuditLog } from '../../../services/record/audit/audit-log.js';
import { initAuditTrail } from '../../../services/record/audit/audit-trail.js';
import { RoomStore } from '../../../services/rooms/room-store.js';
import { installRunRecord, type RunStore } from '../../../services/runs/index.js';
import { openLocalRecords } from '../../../services/runs/records/local-records.js';
import { setLocalRecords } from '../../../services/runs/run-bindings.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../services/runtimes/claude-code/runtime-constants.js';
import {
  helperCallMatcher,
  helperSpawnMatcher,
  spawnCallMatcher,
} from '../../../services/runtimes/claude-code/mcp-tools/helper-calls.js';
import { withRunTurn } from '../../../services/session/message-dispatcher/turn-deps.js';
import { chatTurnRunOf } from '../../../services/session/turn-port/live-runs.js';
import { marksOf } from '../../../services/core/turn-power/turn-levels.js';
import type { TriggerTurnDeps } from '../../../services/session/trigger-turn.js';
import { createBackgroundCalls, setBackgroundCalls } from '../background-call-reads.js';
import { countBackgroundCallsInto } from '../background-calls.js';
import { composeDorkOsToolServer } from '../in-session-tools.js';
import { heldTestTurn } from '../../../__tests__/setup/turn-rules-wiring.js';
import type { FrozenTurnLevel } from '../../../services/runs/turn-levels/run-turn-levels.js';

/** A hook's input, as Claude Code hands it (the SDK's own type stays in its adapter). */
type HookInput = Parameters<ReturnType<typeof helperCallMatcher>['hooks'][number]>[0];

export const CHAT = 'chat-background-port';
export const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
export const HELPER = 'agent-helper-made-up-1';
export const EPOCH = '01BOOTEPOCH000000000000000';
const HOME = '/tmp/background-port';

/** A Claude Code mode's level. */
export const levelOf = (mode: string): TurnPermissionLevel =>
  levelOfMode(CLAUDE_CODE_CAPABILITIES.permissionModes, mode)!;

/** What one world holds, and the knobs a case turns. */
export interface World {
  db: Db;
  store: RunStore;
  /** Every tool run, with the facts it ran under. */
  ran: { tool: string; facts?: CapabilityHandlerContext['sessionTurnFacts'] }[];
  /** Every audit record, as it landed. */
  audit: AuditEvent[];
  /** What a run's turn ended at, as the space side's record reads it. */
  frozen: FrozenTurnLevel;
  /** Whether the agent is paused now. */
  paused: boolean;
  /** The agent's level now. */
  agentLevel: TurnPermissionLevel;
  /** Stands in for the chat's live marks read, when a case makes it fail. */
  marksNow?: () => undefined;
  /** Runs while the run rule waits on the agent's level now, to land something in that wait. */
  duringLevelRead?: () => void;
  /** The live session object, as the runtime keeps it. */
  session: { sdkSessionId: string; eventQueue: StreamEvent[]; cwd: string; permissionMode: string };
}

/** Build a world: the run record, the audit log and the background reads, all wired. */
export function makeWorld(): World {
  const db = createTestDb();
  const world: World = {
    db,
    store: undefined as unknown as RunStore,
    ran: [],
    audit: [],
    frozen: { level: levelOf('default'), marks: {} },
    paused: false,
    agentLevel: levelOf('bypassPermissions'),
    session: { sdkSessionId: CHAT, eventQueue: [], cwd: HOME, permissionMode: 'bypassPermissions' },
  };
  // As this Mac's boot does (`wireRecordPorts`).
  setLocalRecords(openLocalRecords);
  world.store = installRunRecord(db, {
    epoch: EPOCH,
    ownerHolds: () => true,
    turnLevelAtEnd: () => world.frozen,
    // As boot wires it: the run the chat's ended-run marker names.
    endedRunOf: (chatKey) => {
      const marker = chatTurnRunOf(chatKey);
      return marker?.ended ? marker.runId : undefined;
    },
  });
  const log = new AuditLog(db);
  initAuditTrail({
    log,
    accounts: new AccountIds({ db, installId: 'inst-made-up', readOwnerAccount: () => null }),
  });
  log.observe((event) => world.audit.push(event));
  log.observe(countBackgroundCallsInto());
  setBackgroundCalls(
    createBackgroundCalls({
      db,
      homeOf: () => HOME,
      paused: () => world.paused,
      marksNow: (chat, home) => (world.marksNow ? world.marksNow() : marksOf(chat, home)),
      levelOf: async () => {
        world.duringLevelRead?.();
        return world.agentLevel;
      },
    })
  );
  return world;
}

/** A run of the chat, running now under this boot, on Claude Code. */
export function runningRun(world: World): string {
  const run = world.store.create({
    chatKey: CHAT,
    status: 'queued',
    openedBy: 'caller',
    origin: { kind: 'interactive' },
  });
  world.db
    .update(turnRuns)
    .set({
      status: 'running',
      agentId: AGENT,
      runtime: 'claude-code',
      ownerEpoch: EPOCH,
      leaseUntil: Date.now() + 60 * 60_000,
      startedAt: new Date().toISOString(),
    })
    .where(eq(turnRuns.id, run.id))
    .run();
  return run.id;
}

/** End a run, as its settle would: its level is frozen with the ending. */
export function endRun(world: World, runId: string): void {
  world.store.endTurn(world.store.get(runId)!, 'completed');
}

/** A tool call: from a helper when `helper` is given, else from the main thread. */
export type Call = (helper?: string) => Promise<CallToolResult>;

/** The chat's in-session server, kept across turns, and a call that goes through the helper join. */
export async function warmServer(world: World): Promise<Call> {
  const probe = defineCapability({
    id: 'probe.read',
    title: 'Read a probe',
    description: 'Reads nothing.',
    tier: 'observe',
    area: null,
    areaNote: 'test probe',
    input: z.object({}),
    output: z.unknown(),
    surfaces: { mcp: { toolName: 'probe_read', servers: ['in-session'] } },
    invoke: async (_deps: unknown, _input: unknown, context?: CapabilityHandlerContext) => {
      world.ran.push({ tool: 'probe_read', facts: context?.sessionTurnFacts });
      return { read: true };
    },
  });
  const deps = {
    defaultCwd: HOME,
    dorkHome: `${HOME}-home`,
    meshCore: { getSubjectByPath: () => ({ subject: 'agent.probe', agentId: AGENT }) },
  } as unknown as AgentToolDeps;
  // The chat's run holds its rules object while its helpers work, as the seam keeps it (C4).
  heldTestTurn(world.session as { turnRunId?: string }, CHAT);
  const server = composeDorkOsToolServer(
    deps,
    world.session as never,
    CHAT,
    undefined,
    composeRegistry([{ name: 'probe', capabilities: [probe] }], { logger: noopLogger })
  );
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'background-port', version: '0.0.0' });
  await Promise.all([server.instance.connect(serverSide), client.connect(clientSide)]);
  const hook = helperCallMatcher(world.session).hooks[0]!;
  let calls = 0;
  return async (helper) => {
    const toolUseId = `toolu_made_up_${++calls}`;
    // Claude Code's PreToolUse for the call: a helper's names its `agent_id`.
    await hook(
      {
        hook_event_name: 'PreToolUse',
        session_id: CHAT,
        transcript_path: '/tmp/none.jsonl',
        cwd: HOME,
        tool_name: 'mcp__dorkos__probe_read',
        tool_input: {},
        tool_use_id: toolUseId,
        ...(helper ? { agent_id: helper, agent_type: 'general-purpose' } : {}),
      } as HookInput,
      toolUseId,
      { signal: new AbortController().signal }
    );
    return client.callTool({
      name: 'probe_read',
      arguments: {},
      _meta: { 'claudecode/toolUseId': toolUseId },
    }) as Promise<CallToolResult>;
  };
}

/**
 * One dispatched turn of the chat under `runId`: it starts the helpers named,
 * as Claude Code reports them, then runs `during` while the turn is live.
 */
export async function turn(
  runId: string,
  opts: { helpers?: string[]; during?: () => Promise<void> } = {}
): Promise<void> {
  const deps = {
    type: 'claude-code',
    getCapabilities: () => ({}),
    interruptQuery: async () => true,
    sendMessage: () =>
      (async function* (): AsyncGenerator<StreamEvent> {
        for (const taskId of opts.helpers ?? []) {
          yield {
            type: 'background_task_started',
            data: { taskId, taskType: 'agent', startedAt: Date.now(), description: 'Look around' },
          } as StreamEvent;
        }
        await opts.during?.();
        yield { type: 'done', data: { sessionId: CHAT } } as StreamEvent;
      })(),
  } as unknown as TriggerTurnDeps;
  for await (const _event of withRunTurn(deps, runId, {}).sendMessage(CHAT, 'hi', {})) {
    // drained
  }
}

/**
 * A helper of the chat spawning now, as Claude Code reports it: the spawner's
 * `PreToolUse` on `Agent` (the main thread's by default, a helper's when `by`
 * names one, none for a spawn no tool call made), then its `SubagentStart`.
 */
export async function spawn(world: World, helper: string, by: string | 'main' | 'none' = 'main') {
  if (by !== 'none') {
    await spawnCallMatcher(world.session).hooks[0]!(
      {
        hook_event_name: 'PreToolUse',
        session_id: CHAT,
        transcript_path: '/tmp/none.jsonl',
        cwd: HOME,
        tool_name: 'Agent',
        tool_input: {},
        tool_use_id: `toolu_spawn_${helper}`,
        ...(by !== 'main' ? { agent_id: by, agent_type: 'general-purpose' } : {}),
      } as HookInput,
      undefined,
      { signal: new AbortController().signal }
    );
  }
  await helperSpawnMatcher(world.session).hooks[0]!(
    {
      hook_event_name: 'SubagentStart',
      session_id: CHAT,
      transcript_path: '/tmp/none.jsonl',
      cwd: HOME,
      agent_id: helper,
      agent_type: 'general-purpose',
    } as unknown as HookInput,
    undefined,
    { signal: new AbortController().signal }
  );
}

/** The port's refusal code, when the answer is one. */
export function codeOf(answer: CallToolResult): string | undefined {
  if (!answer.isError) return undefined;
  try {
    return (JSON.parse((answer.content[0] as { text: string }).text) as { code?: string }).code;
  } catch {
    return undefined;
  }
}

/** The reasons the port logged for the calls it refused, in order, read off a `logger.warn` spy. */
export function refusalsIn(warn: { mock: { calls: unknown[][] } }): string[] {
  return warn.mock.calls
    .filter((args) => args[0] === '[tools-port] a call was refused')
    .map((args) => (args[1] as { why: string }).why);
}

/** Make the chat an agent's seat in a room; its first message was typed there, not a room turn's. */
export function seatInRoom(world: World, roomId: string): RoomStore {
  const rooms = new RoomStore(world.db);
  const at = new Date().toISOString();
  rooms.createRoom(
    { id: roomId, kind: 'channel', slug: 'made-up', title: 'Made up', topic: null, createdAt: at },
    [{ authorId: AGENT, responseMode: 'always', joinedAt: at }]
  );
  world.db
    .insert(roomSessions)
    .values({ roomId, authorId: AGENT, sessionId: CHAT, createdAt: at })
    .run();
  world.db
    .insert(sessionMetadata)
    .values({ sessionId: CHAT, launchOrigin: 'interactive', createdAt: at })
    .run();
  return rooms;
}

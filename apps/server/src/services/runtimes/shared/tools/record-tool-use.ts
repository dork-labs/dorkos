/**
 * Every tool an agent runs inside its own runtime, in the audit log (spec
 * `audit-trail` PR3).
 *
 * Most of what an agent does happens inside Claude Code, Codex or OpenCode:
 * shell commands, file edits, web fetches. {@link recordToolUse} wraps a runtime at the one
 * seam every turn passes through (`core/runtime-seam/decorate-runtime.ts`),
 * watches the turn's tool events, and records one `runtime.tool_used` row per
 * tool call when it finishes. An interactive chat, a room reply, a scheduled
 * run and a relay delivery all resolve their runtime from the registry, so a
 * turn started anywhere is seen, for all three runtimes.
 *
 * ## Helpers
 *
 * A helper agent's own tool calls do not travel on the parent turn's stream.
 * Claude Code reports them through its SDK hooks, which record them through
 * {@link recordRuntimeToolCall} (`runtimes/claude-code/audit-tool-hooks.ts`).
 * OpenCode reports live child sessions through the same recorder, keyed by
 * the child's native session id and call id (DOR-3609).
 * Codex runs a helper in a thread of its own that DorkOS does not read, so only the helper's
 * start is recorded (`runtime.helper_started`), not the tools it uses; the guide says so.
 *
 * ## What a row holds, and what it does not
 *
 * The tool's name, a short target (the command, the file, an address's host and first path
 * segment), the outcome, and the session and tool-call ids that find it in the transcript; never
 * the full input or output. This file only says what ran: the space side names who ran it, reads
 * the target, sweeps it for secrets and writes the row, through the turn port's `toolCalls`
 * (`@dorkos/shared/space-turn-port`).
 *
 * ## What it skips
 *
 * DorkOS's own tools as the runtime spells them (`mcp__dorkos__*`, `dorkos_*`,
 * a bare name for Doe): the tool gate records those itself, with more to say.
 *
 * ## A turn that ends with a tool still running
 *
 * A tool can outlive the reply that started it: Codex runs background
 * commands, and an interrupted turn leaves a tool unanswered. Such a call is
 * recorded once as `runtime.tool_started` ("still running when the reply
 * ended"), and remembered for its session, so if its result arrives in a later
 * turn it is recorded once as `runtime.tool_used` with the real outcome. A
 * call is never recorded twice as finished, and never as failed on a guess.
 * The recording never changes what a turn yields or how it ends.
 *
 * ## Reads of outside text
 *
 * The same seam marks the turn when a call that reads outside text shows in
 * its stream (`outside-text-stream.ts`; DOR-3969, DOR-5236), for the runtimes
 * with no hook that runs before a tool. That one is not best-effort: a mark
 * that cannot be placed ends the turn.
 *
 * @module services/runtimes/shared/tools/record-tool-use
 */
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { AuditActor } from '@dorkos/shared/audit-schemas';
import { spaceTurns, type RuntimeToolCall } from '@dorkos/shared/space-turn-port';
import type { StreamEvent } from '@dorkos/shared/types';
import {
  CLAUDE_CODE_DORKOS_TOOL_PREFIX,
  CODEX_DORKOS_TOOL_PREFIX,
  OPENCODE_DORKOS_TOOL_PREFIX,
} from '../../../core/tool-names/tool-names.js';
import { homeOf, runtimeFacts, turnAgentOf } from '../../agent-facts.js';
import { outsideTextMarker } from './outside-text-stream.js';

/** The most of a tool's input kept while it streams in, to read its target. */
const MAX_INPUT = 8_000;

/** Sessions whose calls are remembered across turns; the oldest is forgotten first. */
const MAX_REMEMBERED_SESSIONS = 500;

/** Calls remembered per session; the oldest is forgotten first. */
const MAX_REMEMBERED_CALLS = 2_000;

/** How each runtime spells a DorkOS tool's name. */
const DORKOS_PREFIX: Record<string, string> = {
  'claude-code': CLAUDE_CODE_DORKOS_TOOL_PREFIX,
  codex: CODEX_DORKOS_TOOL_PREFIX,
  opencode: OPENCODE_DORKOS_TOOL_PREFIX,
};

/** The registry, as far as this reads it: each capability's MCP tool name. */
interface ToolNameSource {
  readonly capabilities: readonly { readonly surfaces: { readonly mcp?: { toolName: string } } }[];
}

/** Whether a capability lists this MCP tool name; nothing until boot hands in the registry. */
let isCapabilityToolName: (name: string) => boolean = () => false;

/**
 * Hand in the registry boot composed, to tell a DorkOS tool by its bare name (C9b): a name is
 * DorkOS's when a capability lists it as its MCP tool, read live so a mini app's tools count
 * while they run. Until boot calls this, Doe's tool calls are recorded like any other tool's,
 * which records more, never less.
 *
 * @param registry - The composed registry.
 */
export function bindDorkosToolNames(registry: ToolNameSource): void {
  // Linear in the catalog per Doe tool call: fine at today's catalog size. If it ever shows up,
  // a Set of tool names built from the registry (rebuilt when its list changes) is the change.
  isCapabilityToolName = (name) =>
    registry.capabilities.some((capability) => capability.surfaces.mcp?.toolName === name);
}

/**
 * Whether a tool is one of DorkOS's own, as this runtime spells it. Only the
 * runtime's own spelling counts: OpenCode's `dorkos_` would otherwise swallow a
 * user's tool that happens to start with the same word on another runtime.
 *
 * @param runtime - The runtime's type.
 * @param name - The tool's name as that runtime reported it.
 */
export function isDorkosTool(runtime: string, name: string): boolean {
  // Doe hands the model DorkOS's tools under their bare registered names: one is DorkOS's when a
  // capability lists that MCP tool name, as the registry boot handed in answers (C9b).
  if (runtime === 'doe') return isCapabilityToolName(name);
  const prefix = DORKOS_PREFIX[runtime];
  return prefix !== undefined && name.startsWith(prefix);
}

/**
 * Calls already recorded as finished, per session, kept across turns so a
 * result that arrives in a later turn, or by a second route, is recorded once.
 * Bounded both ways; a forgotten call can at worst be recorded twice.
 */
const finished = new Map<string, Set<string>>();

/** Calls recorded as still running, per session, waiting for their result. */
const stillRunning = new Map<string, Map<string, RuntimeToolCall>>();

/** The set for a session in `map`, creating it and forgetting the oldest session when full. */
function bucket<V>(map: Map<string, V>, sessionId: string, make: () => V): V {
  let value = map.get(sessionId);
  if (value === undefined) {
    if (map.size >= MAX_REMEMBERED_SESSIONS) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    value = make();
    map.set(sessionId, value);
  }
  return value;
}

type CallIdentity = Pick<RuntimeToolCall, 'sessionId' | 'toolCallId' | 'runtime' | 'helperId'>;

// OpenCode's call IDs are local to the native session. Keep each child distinct
// from siblings and the parent, without changing the IDs written to the row.
// Other runtimes may report the same call through hooks and the parent stream.
function callKey(call: CallIdentity): string {
  const child = call.runtime === 'opencode' ? call.helperId : undefined;
  return JSON.stringify([child, call.toolCallId]);
}

/** Whether a call was already recorded as finished. */
export function isFinished(call: CallIdentity): boolean {
  return finished.get(call.sessionId)?.has(callKey(call)) === true;
}

/** Remember a call as finished. */
function markFinished(call: CallIdentity): void {
  const set = bucket(finished, call.sessionId, () => new Set<string>());
  if (set.size >= MAX_REMEMBERED_CALLS) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
  const key = callKey(call);
  set.add(key);
  stillRunning.get(call.sessionId)?.delete(key);
}

/**
 * Record one finished tool call, once. The shared path for the stream wrapper
 * and the Claude Code SDK hooks, which can both see a call; whichever reports
 * it first wins.
 *
 * @param call - The call.
 * @param outcome - How it came out.
 * @param error - What went wrong, when it failed.
 */
export function recordRuntimeToolCall(
  call: RuntimeToolCall,
  outcome: 'ok' | 'failed' | 'refused',
  error?: string
): void {
  if (isFinished(call)) return;
  if (isDorkosTool(call.runtime, call.name)) return;
  markFinished(call);
  spaceTurns().toolCalls.record({ ...call, outcome, ...(error ? { error } : {}) });
}

/**
 * Record a call the turn ended without a result for, and remember it so a
 * later result settles it once.
 *
 * @param call - The call.
 */
function recordStillRunning(call: RuntimeToolCall): void {
  if (isFinished(call)) return;
  const waiting = bucket(stillRunning, call.sessionId, () => new Map<string, RuntimeToolCall>());
  const key = callKey(call);
  if (waiting.has(key)) return;
  if (waiting.size >= MAX_REMEMBERED_CALLS) {
    const oldest = waiting.keys().next().value;
    if (oldest !== undefined) waiting.delete(oldest);
  }
  // Remember the target, not the input: an input can be 8 KB, a target 200 bytes.
  const target = spaceTurns().toolCalls.targetOf(call.name, call.input);
  const remembered = target === undefined ? call : { ...call, input: '', target };
  waiting.set(key, remembered);
  spaceTurns().toolCalls.record({ ...call, phase: 'still_running', outcome: 'ok' });
}

/**
 * Forget every remembered call. For tests.
 *
 * @internal Exported for testing.
 */
export function resetRecordedToolCalls(): void {
  finished.clear();
  stillRunning.clear();
}

/** Read a tool event's fields defensively. */
function toolFields(event: StreamEvent): {
  id: string;
  name: string;
  input?: string;
  status?: string;
} {
  const data = (event.data ?? {}) as Record<string, unknown>;
  return {
    id: typeof data.toolCallId === 'string' ? data.toolCallId : '',
    name: typeof data.toolName === 'string' ? data.toolName : '',
    ...(typeof data.input === 'string' ? { input: data.input } : {}),
    ...(typeof data.status === 'string' ? { status: data.status } : {}),
  };
}

async function* recordDuring(
  runtime: AgentRuntime,
  sessionId: string,
  opts: MessageOpts | undefined,
  source: AsyncIterable<StreamEvent>
): AsyncGenerator<StreamEvent> {
  /**
   * Calls seen and not yet settled. `inputDone` says the runtime finished
   * sending the input, so the tool was at least asked to run: a call cut off
   * while its input was still streaming in never ran and is not recorded.
   */
  const pending = new Map<string, { name: string; input: string; inputDone: boolean }>();
  /** Every tool call id this turn saw, so a helper the runtime started through one is not counted again. */
  const seen = new Set<string>();
  let actor: AuditActor | undefined;
  const actorOf = (): AuditActor | undefined =>
    (actor ??= spaceTurns().toolCalls.actorOf(runtime.type, opts));
  const callOf = (
    toolCallId: string,
    call: { name: string; input: string }
  ): RuntimeToolCall | undefined => {
    const who = actorOf();
    return who
      ? {
          runtime: runtime.type,
          sessionId,
          toolCallId,
          actor: who,
          name: call.name,
          input: call.input,
        }
      : undefined;
  };

  /** Watch one event. Guarded by the caller: recording is never worth a turn. */
  const watch = (event: StreamEvent): void => {
    if (event.type === 'background_task_started') {
      const data = (event.data ?? {}) as Record<string, unknown>;
      const taskId = typeof data.taskId === 'string' ? data.taskId : '';
      const viaCall = typeof data.toolUseId === 'string' ? data.toolUseId : taskId;
      // A helper started by a tool call this turn already shows as that call.
      if (data.taskType !== 'agent' || !taskId || seen.has(taskId) || seen.has(viaCall)) return;
      const who = actorOf();
      if (!who) return;
      const description = typeof data.description === 'string' ? data.description : '';
      spaceTurns().toolCalls.record({
        runtime: runtime.type,
        sessionId,
        toolCallId: taskId,
        name: 'helper',
        input: '',
        actor: who,
        phase: 'helper_started',
        outcome: 'ok',
        ...(description ? { description } : {}),
      });
      return;
    }
    if (
      event.type !== 'tool_call_start' &&
      event.type !== 'tool_call_delta' &&
      event.type !== 'tool_call_end' &&
      event.type !== 'tool_result'
    ) {
      return;
    }
    const fields = toolFields(event);
    if (!fields.id) return;
    seen.add(fields.id);
    const identity = { sessionId, toolCallId: fields.id, runtime: runtime.type };
    if (isFinished(identity)) return;
    // A result for a call an earlier turn left running settles it now.
    const earlier = stillRunning.get(sessionId)?.get(callKey(identity));
    let call = pending.get(fields.id);
    if (!call && earlier) {
      call = { name: earlier.name, input: earlier.input, inputDone: true };
      pending.set(fields.id, call);
    }
    if (!call) {
      if (!fields.name || isDorkosTool(runtime.type, fields.name)) return;
      call = { name: fields.name, input: '', inputDone: false };
      pending.set(fields.id, call);
    }
    // Claude streams its input in deltas and closes it with `tool_call_end`;
    // the other runtimes send it whole, on the start or the result.
    if (
      event.type === 'tool_call_end' ||
      (event.type !== 'tool_call_delta' && fields.input !== undefined && fields.input !== '')
    ) {
      call.inputDone = true;
    }
    if (fields.input !== undefined && call.input.length < MAX_INPUT) {
      // Claude streams its input in pieces; Codex and OpenCode send it whole.
      call.input =
        event.type === 'tool_call_delta'
          ? (call.input + fields.input).slice(0, MAX_INPUT)
          : fields.input.slice(0, MAX_INPUT);
    }
    // Only a terminal status settles a call. Claude's `tool_call_end` means the
    // INPUT finished streaming, with the tool still in flight (DOR-2011).
    if (fields.status === 'complete' || fields.status === 'error') {
      pending.delete(fields.id);
      const finishedCall = earlier ?? callOf(fields.id, call);
      if (finishedCall) {
        recordRuntimeToolCall(
          { ...finishedCall, input: call.input || finishedCall.input },
          fields.status === 'complete' ? 'ok' : 'failed'
        );
      }
    }
  };
  const markOutsideText = outsideTextMarker(runtime.type, sessionId, opts);
  try {
    for await (const event of source) {
      markOutsideText(event);
      try {
        watch(event);
      } catch {
        // Recording is never worth a turn.
      }
      yield event;
    }
  } finally {
    markOutsideText.end();
    for (const [toolCallId, call] of pending) {
      if (!call.inputDone) continue;
      try {
        const running = callOf(toolCallId, call);
        if (running) recordStillRunning(running);
      } catch {
        // Recording is never worth a turn.
      }
    }
  }
}

/** Where a turn stood and whom it acted for: what a turn the agent starts on its own is read by. */
type TurnPlace = Pick<MessageOpts, 'cwd' | 'forAgent'>;

/** Sessions whose latest sent turn's place is remembered, as `turn-marks.ts` remembers them. */
const MAX_REMEMBERED_PLACES = 10_000;

/**
 * Wrap a runtime so every tool call in its turns is recorded in the audit log: the turns sent to
 * it, and the turns it starts on its own (`onRuntimeTurn`: a wake after background work, a
 * helper's report), which are watched for reads of outside text the same way (DOR-5747).
 *
 * @param runtime - The runtime to wrap.
 * @param recordedAgentOf - The agent recorded for a session at launch, for a turn the runtime
 *   starts where no agent is named: no agent the turn was for, and a folder outside every home.
 * @returns A proxy over the runtime that watches its tool events.
 */
export function recordToolUse(
  runtime: AgentRuntime,
  recordedAgentOf?: (sessionId: string) => Promise<string | null | undefined>
): AgentRuntime {
  // Where each session's latest sent turn stood, so a turn its agent starts later is recorded as,
  // and marked against, the same agent. Per wrapper: the registry wraps one per runtime type.
  // A turn under an id no sent turn used reads its folder from the runtime instead; the mark
  // itself lands on the chat whichever id it comes under (the port's `markOutsideText`).
  const places = new Map<string, TurnPlace>();
  const remember = (sessionId: string, opts: MessageOpts | undefined): void => {
    const cwd = opts?.cwd ?? opts?.roomTurn?.cwd;
    const forAgent = turnAgentOf(opts);
    places.delete(sessionId);
    if (!cwd && !forAgent) return;
    places.set(sessionId, { ...(cwd ? { cwd } : {}), ...(forAgent ? { forAgent } : {}) });
    if (places.size > MAX_REMEMBERED_PLACES) places.delete(places.keys().next().value!);
  };
  const placeOf = (target: AgentRuntime, sessionId: string): TurnPlace => {
    const place = places.get(sessionId) ?? {};
    if (place.cwd) return place;
    try {
      const cwd = target.getSessionCwd?.(sessionId);
      return cwd ? { ...place, cwd } : place;
    } catch {
      // An unknown folder names no agent by itself: the agent the turn was for, if any, still does.
      return place;
    }
  };
  /**
   * Whether a folder is an agent's home by itself. A folder refused an owner, or one whose owner
   * cannot be looked up, is not.
   */
  const namesAnAgent = (cwd: string | undefined): boolean => {
    try {
      return homeOf(runtimeFacts().home(cwd)) !== undefined;
    } catch {
      return false;
    }
  };
  /**
   * A turn the runtime started, watched where it stands. When that place names no agent (no agent
   * the turn was for, and a folder that is in no agent's home, is refused one, or cannot be looked
   * up), the agent recorded for the session names it, so a mark it gets reaches callers that can
   * name only the agent. A known agent the turn was for is never replaced.
   */
  async function* ownTurn(
    target: AgentRuntime,
    sessionId: string,
    events: AsyncIterable<StreamEvent>
  ): AsyncGenerator<StreamEvent> {
    let place = placeOf(target, sessionId);
    // Only a place that names no agent reads the recorded one: a known agent the turn was for, or a
    // folder that is already an agent's home, names the agent itself.
    if (!place.forAgent && recordedAgentOf && !namesAnAgent(place.cwd)) {
      try {
        const forAgent = await recordedAgentOf(sessionId);
        if (forAgent) place = { ...place, forAgent };
      } catch {
        // No recorded agent: the folder alone names it, as before.
      }
    }
    yield* recordDuring(target, sessionId, place, events);
  }
  return new Proxy(runtime, {
    get(target, prop) {
      if (prop === 'sendMessage') {
        return (
          sessionId: string,
          content: string,
          opts?: MessageOpts
        ): AsyncGenerator<StreamEvent> => {
          remember(sessionId, opts);
          return recordDuring(
            target,
            sessionId,
            opts,
            target.sendMessage(sessionId, content, opts)
          );
        };
      }
      if (prop === 'onRuntimeTurn' && typeof target.onRuntimeTurn === 'function') {
        const subscribe = target.onRuntimeTurn.bind(target);
        return (listener: (sessionId: string, events: AsyncIterable<StreamEvent>) => void) =>
          subscribe((sessionId, events) => listener(sessionId, ownTurn(target, sessionId, events)));
      }
      // The real target, not the proxy, so methods touching private fields resolve on their owner.
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

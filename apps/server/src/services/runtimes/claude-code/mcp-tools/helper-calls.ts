/**
 * Which helper a DorkOS tool call came from (spec `computer-side-starts-alone`
 * §5.1, condition 1; step C11-3).
 *
 * Claude Code names a helper agent's tool calls only to its hooks: a
 * `PreToolUse` input carries `agent_id` for a call a helper makes, and none for
 * a call on the main thread. The in-process tool handler gets the call's
 * `tool_use_id` (as `_meta["claudecode/toolUseId"]`, the same id the hook saw)
 * but not who made it. So the hook notes `tool_use_id → agent_id` for every
 * DorkOS tool a helper calls, per session, and the handler looks its call up:
 * found, the call is that helper's, whose `agent_id` is the id its
 * `task_started` registered (`task_id`); not found, it is the main thread's.
 * The handler forgets the entry once its call is done.
 *
 * A `SubagentStart` hook also notes when each helper was seen spawning
 * (`performance.now()`, this process's monotonic clock), so a helper no run
 * registered counts as the live turn's only when it spawned inside that turn:
 * an older turn's fork that first calls after a newer turn started is refused.
 * `SubagentStart` names no parent (SDK 0.3.304: `agent_id` and `agent_type`
 * only), so a spawn counts only when it can be tied to the MAIN thread: a
 * `PreToolUse` on the spawn tool (`Agent`, or the older `Task`) with no
 * `agent_id` is waiting for it, and no helper's spawn call is. A spawn a helper
 * or a workflow made, or one that cannot be told apart, is noted nowhere: its
 * helper is refused mid-turn until its `task_started` registers it.
 *
 * A live fact for the call, like the session's other live facts: the glue
 * hands it on and decides nothing with it. Measured on SDK 0.3.304, the hook
 * fires before the handler, also with helpers running side by side.
 *
 * @module services/runtimes/claude-code/mcp-tools/helper-calls
 */
import type { HookCallback, HookCallbackMatcher } from '@anthropic-ai/claude-agent-sdk';
import { IN_SESSION_TOOL_PREFIX } from '../../../core/tool-names/tool-names.js';

/**
 * The `_meta` key Claude Code puts the call's `tool_use_id` under, on an in-process tool call.
 *
 * @internal Exported for testing.
 */
export const TOOL_USE_ID_META_KEY = 'claudecode/toolUseId';

/**
 * The most calls one session remembers at once. A call another hook refused never reaches the
 * handler, so its entry is never taken; past this, the oldest goes first.
 */
const MAX_NOTED_CALLS = 256;

/** Per session (its live object), each helper call's `tool_use_id` → the helper's `agent_id`. */
const noted = new WeakMap<object, Map<string, string>>();

/** Per session, each helper's `agent_id` → when it was seen spawning (`performance.now()`). */
const spawned = new WeakMap<object, Map<string, number>>();

/** The spawn tools: Claude Code's `Agent`, and `Task`, its older name. */
const SPAWN_TOOLS = /^(Agent|Task)$/;

/** How long a spawn call waits for its `SubagentStart` before it is forgotten. */
const SPAWN_CALL_TTL_MS = 10_000;

/** Per session, spawn calls not yet matched to a `SubagentStart`: when each came, by who made it. */
const pendingSpawns = new WeakMap<object, { main: number[]; helper: number[] }>();

/** The session's pending spawn calls, with those past their wait dropped. */
function pendingOf(session: object, now: number): { main: number[]; helper: number[] } {
  const fresh = (at: number) => now - at <= SPAWN_CALL_TTL_MS;
  const was = pendingSpawns.get(session) ?? { main: [], helper: [] };
  const pending = { main: was.main.filter(fresh), helper: was.helper.filter(fresh) };
  pendingSpawns.set(session, pending);
  return pending;
}

/**
 * The `PreToolUse` hook that notes each spawn call and who made it: the main
 * thread (no `agent_id`) or a helper. Observe-only: it answers `{}`.
 *
 * @param session - The live session the launch is for.
 */
function createSpawnCallHook(session: object): HookCallback {
  return async (hookInput) => {
    if (hookInput.hook_event_name !== 'PreToolUse' || !SPAWN_TOOLS.test(hookInput.tool_name)) {
      return {};
    }
    const now = performance.now();
    const pending = pendingOf(session, now);
    (hookInput.agent_id ? pending.helper : pending.main).push(now);
    return {};
  };
}

/**
 * The matcher entry a launch adds to its `PreToolUse` list for the spawn tools.
 *
 * @param session - The live session the launch is for.
 */
export function spawnCallMatcher(session: object): HookCallbackMatcher {
  return { matcher: SPAWN_TOOLS.source, hooks: [createSpawnCallHook(session)] };
}

/** The calls a session has noted, made on first use. */
function callsOf(session: object): Map<string, string> {
  let calls = noted.get(session);
  if (!calls) {
    calls = new Map();
    noted.set(session, calls);
  }
  return calls;
}

/**
 * The `PreToolUse` hook that notes which helper makes each DorkOS tool call.
 * Observe-only: it answers `{}`, so it holds, changes and refuses nothing.
 *
 * @param session - The live session the launch is for; the key the handler looks under.
 */
function createHelperCallHook(session: object): HookCallback {
  return async (hookInput) => {
    if (hookInput.hook_event_name !== 'PreToolUse' || !hookInput.agent_id) return {};
    if (!hookInput.tool_name.startsWith(IN_SESSION_TOOL_PREFIX)) return {};
    const calls = callsOf(session);
    calls.set(hookInput.tool_use_id, hookInput.agent_id);
    if (calls.size > MAX_NOTED_CALLS) {
      const oldest = calls.keys().next().value;
      if (oldest !== undefined) calls.delete(oldest);
    }
    return {};
  };
}

/**
 * The matcher entry a launch adds to its `PreToolUse` list: DorkOS's own tools. A pattern with an
 * anchor, never a bare prefix: the CLI reads a matcher of word characters alone as a list of exact
 * tool names.
 *
 * @param session - The live session the launch is for.
 */
export function helperCallMatcher(session: object): HookCallbackMatcher {
  return { matcher: `^${IN_SESSION_TOOL_PREFIX}.*`, hooks: [createHelperCallHook(session)] };
}

/**
 * The `SubagentStart` hook that notes when each helper of the session was seen
 * spawning. Observe-only: it answers `{}`.
 *
 * @param session - The live session the launch is for; the key the handler looks under.
 */
function createHelperSpawnHook(session: object): HookCallback {
  return async (hookInput) => {
    if (hookInput.hook_event_name !== 'SubagentStart') return {};
    const now = performance.now();
    const pending = pendingOf(session, now);
    // A helper's spawn call waiting too: it cannot be told which one this is, so not the main's.
    if (pending.helper.length > 0) {
      pending.helper.shift();
      return {};
    }
    if (pending.main.length === 0) return {};
    pending.main.shift();
    let helpers = spawned.get(session);
    if (!helpers) {
      helpers = new Map();
      spawned.set(session, helpers);
    }
    helpers.delete(hookInput.agent_id);
    helpers.set(hookInput.agent_id, now);
    if (helpers.size > MAX_NOTED_CALLS) {
      const oldest = helpers.keys().next().value;
      if (oldest !== undefined) helpers.delete(oldest);
    }
    return {};
  };
}

/**
 * The matcher entry a launch puts in its `SubagentStart` list.
 *
 * @param session - The live session the launch is for.
 */
export function helperSpawnMatcher(session: object): HookCallbackMatcher {
  return { hooks: [createHelperSpawnHook(session)] };
}

/** One call's helper, read by the handler and forgotten once the call is done. */
export interface HelperOfCall {
  /** The helper's `agent_id`, or `undefined` for a call on the main thread. */
  readonly helperId: string | undefined;
  /** When that helper was seen spawning (`performance.now()`), if the hook saw it. */
  readonly spawnedAt: number | undefined;
  /** Forget the call's entry. */
  readonly done: () => void;
}

/**
 * The helper that made one call, by the call's `_meta`. A call with no
 * `tool_use_id`, or one no helper hook noted, is the main thread's.
 *
 * @param session - The live session, or none for an introspection build.
 * @param meta - The request's `_meta`, as the handler got it.
 */
export function helperOfCall(
  session: object | undefined,
  meta: Record<string, unknown> | undefined
): HelperOfCall {
  const toolUseId = meta?.[TOOL_USE_ID_META_KEY];
  if (session === undefined || typeof toolUseId !== 'string') {
    return { helperId: undefined, spawnedAt: undefined, done: () => {} };
  }
  const calls = noted.get(session);
  const helperId = calls?.get(toolUseId);
  return {
    helperId,
    spawnedAt: helperId !== undefined ? spawned.get(session)?.get(helperId) : undefined,
    done: () => calls?.delete(toolUseId),
  };
}

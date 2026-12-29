/**
 * Mark the turn when a call that reads outside text shows in its stream (DOR-3969, DOR-5236): a web
 * search, a page fetch, another MCP server's tool, a shell command that fetches from the network, a
 * file read in a folder of outside files (`runtimes/shared/tools/outside-text-tools.ts` decides).
 * In a chat a person cleared of its launcher's mark, a file read, search or shell command that may
 * reach a file changed since the launcher took outside words marks too, with the launcher's sources
 * (`runtimes/shared/tools/cleared-file-reads.ts`).
 * Codex, OpenCode and Doe have no hook that runs before a tool, so this is where they are seen, and
 * a send the model makes once the result is back is held. Claude Code is marked earlier, by its
 * `PreToolUse` hook, and again here, which changes nothing.
 *
 * A call is judged by its name as it starts, and again by its input once that is whole: Codex,
 * OpenCode and Doe send the input with the start, Claude Code streams it in pieces and closes it
 * with `tool_call_end`.
 *
 * A helper those runtimes start runs where this stream may not show its tools (Codex runs one in a
 * thread of its own), so starting one marks the turn too. Claude Code's hook sees a helper's calls.
 *
 * Not guarded like the audit recording: a mark that cannot be placed ends the turn rather than
 * letting it go on unmarked, and a call that cannot be judged counts as one that reads outside text.
 * A turn whose home cannot be looked up is marked on its chat, and on the agent it names if any;
 * every call in it counts as one that reads outside text, and none counts as a trusted read.
 *
 * The watcher also holds the turn's MCP endpoint capture open for as long as the stream runs
 * (`mcp-endpoint-capture.ts`), and names an MCP read's endpoint from it.
 *
 * @module services/runtimes/shared/tools/outside-text-stream
 */
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import type { ReadMarkSource } from '@dorkos/shared/computer-records';
import { spaceTurns } from '@dorkos/shared/space-turn-port';
import { homeOf, runtimeFacts, turnAgentOf } from '../../agent-facts.js';
import type { CallPlace } from './outside-file-places.js';
import {
  clearedInstructionSources,
  clearedReadSources,
  noteMarkedFileRead,
  openMcpCaptureTurn,
  outsideTextSourceOf,
  toolReadsOutsideText,
  withMcpEndpoint,
} from './outside-text-tools.js';

/** The most of a call's streamed input kept; past it the input no longer parses, and a command marks. */
const MAX_STREAMED_INPUT = 200_000;

/**
 * A safety bound on running turns' markers, for streams nobody closed: far above how many turns
 * one computer runs at once, so a running chat is not dropped.
 */
const MAX_TURN_MARKERS = 10_000;
/** Each chat's running turn's mark, which knows the agent the turn acts as; dropped at its end. */
const turnMarkers = new Map<string, (source: ReadMarkSource) => void>();

/**
 * Mark a chat's running turn as one that read outside text, from a runtime's own notice that is
 * not a tool call (what Codex is typed into a running command): with the agent its latest turn
 * acts as, so callers that name only the agent see the mark too.
 *
 * @param sessionId - The chat.
 * @param source - What the turn read (`outside-text-source.ts`).
 */
export function markChatTurnOutsideText(sessionId: string, source: ReadMarkSource): void {
  const mark = turnMarkers.get(sessionId);
  if (mark) mark(source);
  else spaceTurns().markOutsideText(sessionId, undefined, source);
}

/** What follows one turn's events to notice changes to agents' own files (`record/agent-files`). */
export type AgentFileTurns = (
  sessionId: string,
  place: { home: string | undefined; runtime: string; cwd: string | undefined }
) => { event(event: StreamEvent): void; end(): void };
let agentFileTurns: AgentFileTurns | undefined;

/**
 * Hand over what follows each turn to notice changes to agents' own files (startup), or
 * `undefined` for none. A port, so the computer side's import closure holds.
 *
 * @param next - Called as each turn's stream starts.
 */
export function setAgentFileTurns(next: AgentFileTurns | undefined): void {
  agentFileTurns = next;
}

/** A turn's watcher: hand it each event, and end it when the turn's stream ends. */
export type OutsideTextMarker = ((event: StreamEvent) => void) & {
  /** The turn's stream ended: the chat's running-turn mark no longer names this turn. */
  end: () => void;
};

/** A call seen in this turn and not yet judged by its whole input. */
interface OpenCall {
  name: string;
  input: string;
}

/** Read a tool event's id, name and input defensively. */
function fieldsOf(event: StreamEvent): { id: string; name: string; input?: string } {
  const data = (event.data ?? {}) as Record<string, unknown>;
  return {
    id: typeof data.toolCallId === 'string' ? data.toolCallId : '',
    name: typeof data.toolName === 'string' ? data.toolName : '',
    ...(typeof data.input === 'string' ? { input: data.input } : {}),
  };
}

/**
 * A watcher for one turn's stream that marks the turn when a call in it reads outside text.
 *
 * @param runtime - The runtime's type.
 * @param sessionId - The chat the turn runs in.
 * @param opts - The turn's options: its working folder and the agent it acts as.
 * @returns A function to hand each event to, before it is passed on, and `end` to call when the
 *   turn's stream ends.
 */
export function outsideTextMarker(
  runtime: string,
  sessionId: string,
  opts: MessageOpts | undefined
): OutsideTextMarker {
  const open = new Map<string, OpenCall>();
  /** Calls already judged by their whole input, or marked: neither is judged again. */
  const settled = new Set<string>();
  let agentHome: string | undefined;
  let place: CallPlace | undefined;
  /** Whether the turn's home could not be looked up: every call then counts as reading outside. */
  let unplaced = false;
  /**
   * The agent the turn names, unchecked, when its home could not be looked up: never a resolved
   * home, so it only says whose running marks to add to, and no read under it counts as trusted.
   */
  let unresolvedAgentPath: string | undefined;
  const placeOf = (): CallPlace => {
    if (place) return place;
    try {
      agentHome = homeOf(runtimeFacts().home(opts?.cwd, turnAgentOf(opts)));
    } catch {
      // The mark still lands: on the chat, and on the agent the turn names, if any.
      unplaced = true;
      unresolvedAgentPath = turnAgentOf(opts);
    }
    place = {
      ...(opts?.cwd ? { cwd: opts.cwd } : {}),
      ...(agentHome ? { agentHome } : {}),
    };
    return place;
  };
  const mark = (source: ReadMarkSource): void => {
    placeOf();
    if (unplaced)
      spaceTurns().markOutsideText(sessionId, unresolvedAgentPath, source, { mayTrust: false });
    else spaceTurns().markOutsideText(sessionId, agentHome, source);
  };
  turnMarkers.delete(sessionId);
  turnMarkers.set(sessionId, mark);
  if (turnMarkers.size > MAX_TURN_MARKERS) turnMarkers.delete(turnMarkers.keys().next().value!);
  // This turn's MCP endpoints, as its own launch reports them; closed with the stream.
  const closeMcpCapture = openMcpCaptureTurn(sessionId);
  const sourceOf = (name: string, input: string | undefined): ReadMarkSource =>
    withMcpEndpoint(
      runtime,
      sessionId,
      outsideTextSourceOf(runtime, name, input === '' ? undefined : input, opts?.cwd)
    );
  /**
   * A chat cleared of its launcher's mark owes the launcher's sources on a changed file
   * (`cleared-file-reads.ts`). Claude Code's hook asks before the tool runs, so not again here.
   */
  const owedBy = (name: string, input: string | undefined): readonly ReadMarkSource[] =>
    runtime === 'claude-code'
      ? []
      : clearedReadSources(runtime, sessionId, name, input === '' ? undefined : input, opts?.cwd);
  /** Claude Code's hook asks this before the tool runs, so not again here. */
  const readMarkedFile = (name: string, input: string | undefined): void => {
    if (runtime === 'claude-code') return;
    const place = { ...placeOf(), ...(unplaced ? { mayTrust: false as const } : {}) };
    noteMarkedFileRead(runtime, sessionId, name, input === '' ? undefined : input, place);
  };
  const reads = (name: string, input: string | undefined): boolean => {
    try {
      const callPlace = placeOf();
      return (
        unplaced || toolReadsOutsideText(runtime, name, input === '' ? undefined : input, callPlace)
      );
    } catch {
      return true;
    }
  };

  const files = agentFileTurns?.(sessionId, {
    home: placeOf().agentHome,
    runtime,
    cwd: opts?.cwd,
  });
  /** Whether this turn's start was checked against the files a runtime loads on its own. */
  let startChecked = false;
  const watch = (event: StreamEvent): void => {
    // On the first event, once the turn's own start is recorded: a chat a person cleared marks
    // with its launcher's sources when a file the runtime loads with no tool call changed.
    if (!startChecked) {
      startChecked = true;
      clearedInstructionSources(sessionId, opts?.cwd, placeOf().agentHome).forEach(mark);
    }
    files?.event(event);
    if (event.type === 'background_task_started') {
      if (runtime === 'claude-code') return;
      if ((event.data as { taskType?: unknown } | undefined)?.taskType === 'agent') {
        mark({ kind: 'unknown', tool: 'helper' });
      }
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
    const fields = fieldsOf(event);
    if (!fields.id) {
      if (event.type === 'tool_call_start' && reads(fields.name, fields.input)) {
        mark(sourceOf(fields.name, fields.input));
      }
      if (event.type === 'tool_call_start') {
        owedBy(fields.name, fields.input).forEach(mark);
        readMarkedFile(fields.name, fields.input);
      }
      return;
    }
    if (settled.has(fields.id)) return;
    let call = open.get(fields.id);
    if (!call) {
      if (!fields.name) return;
      call = { name: fields.name, input: '' };
      open.set(fields.id, call);
    }
    if (fields.input !== undefined) {
      call.input = (
        event.type === 'tool_call_delta' ? call.input + fields.input : fields.input
      ).slice(0, MAX_STREAMED_INPUT);
    }
    // Mid-stream pieces wait for the whole input; the start is judged by its name, and by its input
    // when it came whole.
    if (event.type === 'tool_call_delta') return;
    const readsOutside = reads(call.name, call.input);
    // Claude Code's start may carry only the first piece; its input is whole at `tool_call_end`.
    const whole =
      call.input !== '' && (runtime !== 'claude-code' || event.type !== 'tool_call_start');
    if (readsOutside || whole || event.type === 'tool_result') {
      settled.add(fields.id);
      open.delete(fields.id);
      owedBy(call.name, call.input).forEach(mark);
      readMarkedFile(call.name, call.input);
    }
    if (readsOutside) mark(sourceOf(call.name, call.input));
  };
  return Object.assign(watch, {
    end: () => {
      if (turnMarkers.get(sessionId) === mark) turnMarkers.delete(sessionId);
      closeMcpCapture();
      files?.end();
    },
  });
}

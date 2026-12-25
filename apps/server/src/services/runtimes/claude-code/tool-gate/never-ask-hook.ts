/**
 * At Never ask, DorkOS's own safe tools run again (DOR-3042, after #3072).
 *
 * Under `dontAsk` Claude Code never calls `canUseTool`: anything its allow
 * rules don't name is refused before DorkOS is asked (QA, 0 calls in 27
 * cases). So a Never ask chat couldn't read or post to its own room, though
 * those calls run unasked in every other mode. A static allow rule was
 * rejected: it would skip every per-call check DorkOS makes and match any
 * server that calls itself `dorkos`. This hook makes the same per-call
 * decision the gate makes, and only says `allow` when it is certain.
 *
 * **What it allows.** A call to one of {@link DORKOS_AGENT_TOOLS}, by its exact
 * in-session name, served by the server DorkOS registered (`source: 'sdk'`,
 * which only the host can set; a missing or other source gets nothing), that
 * {@link dorkosAutoAllows} lets run for this session RIGHT NOW: the running
 * turn's ceilings, `control_ui` per effect, and the identity the room verbs
 * need. Nothing else: never a built-in tool, so Bash, Edit, Write and WebFetch
 * stay refused. A schedule's person-approved connector reads run here too, each by
 * its exact rule and with its own audit row (`approved-connector-reads.ts`,
 * DOR-4832). Beside them, the named status reads
 * ({@link NEVER_ASK_STATUS_READS_QUALIFIED}, DOR-3971), never in a turn that carries an
 * outsider's words, and those alone also at Ask first and Accept edits (DOR-4601): a PreToolUse
 * `allow` skips the card there, which a scheduled run has nobody to answer.
 *
 * **Stricter than the gate in one place.** A turn held for a stranger gets no
 * `chat_send` at all, not even a queued one. A turn that only carries an
 * outsider's words on may send one: the message carries the mark, so the chat
 * it reaches is gated the same way (DOR-3390, Security's condition on #3201's
 * one-hop laundering point). A turn held to any ceiling, or marked without
 * one, gets no account tools. A marked turn lists none of its own connection
 * grants either (DOR-3205).
 *
 * **It only ever allows, and only at Never ask** (the status reads aside). In every other mode, and on
 * any doubt (a throw, a slow lookup, an unknown name), it answers nothing, so
 * `dontAsk` refuses as before and every other mode reaches `canUseTool` as
 * before. A deny rule still beats its allow (QA, proven on the CLI). One
 * refusal it does spell out, at Never ask only: an own-grant read in a marked
 * turn gets a `deny` that says the mark is why (DOR-4832), so a run learns to
 * list its grants before it reads. That `deny` also beats a folder allow rule.
 *
 * Read at CALL time from the session, never captured at launch: a warm process
 * serves many turns, and the ceiling is assigned per send.
 *
 * @module services/runtimes/claude-code/tool-gate/never-ask-hook
 */
import type {
  HookCallback,
  HookCallbackMatcher,
  PreToolUseHookInput,
} from '@anthropic-ai/claude-agent-sdk';
import { CHAT_SEND_TOOL } from '@dorkos/shared/chat-messages';
import { chatReadOutsideWords } from '../../../core/turn-power/chat-outside-words.js';
import { marksHold } from '../../../core/turn-power/turn-marks.js';
import { marksOf } from '../../../core/turn-power/turn-levels.js';
import { NEVER_ASK_MODE_ID } from '../runtime-constants.js';
import { IN_SESSION_TOOL_PREFIX, inSessionToolName } from '../../../core/tool-names/tool-names.js';
import { failClosed } from './mcp-tool-guards.js';
import { ceilingOn, gatePermissionMode, heldForOutsider } from '../turn-permission.js';
import { DORKOS_AGENT_TOOLS, dorkosAutoAllows } from './auto-allow.js';
import {
  NEVER_ASK_STATUS_READS_QUALIFIED,
  statusReadRunsUnasked,
  yesOrDoubtful,
} from './never-ask-status-reads.js';
import { OWN_CONNECTION_READS_QUALIFIED } from './own-connection-reads.js';
import { approvedReadFor, type ApprovedReadSession } from './approved-connector-reads.js';
import { reportMarkRefused } from '../../shared/policy/mark-refusal-report.js';
import { recordApprovedConnectorRead, type AuditToolHookOptions } from '../audit-tool-hooks.js';
import type { ToolApprovalContext, ToolGateLogger } from '../messaging/interactive-handlers.js';

/** What the hook reads from the session, at call time: mode, ceilings, this turn's approved rules. */
export type NeverAskSession = ApprovedReadSession;

/** How long the decision may take before it counts as doubt. */
export const NEVER_ASK_HOOK_TIMEOUT_MS = 5_000;

/** Tools refused outright in a held or marked turn: the accounts. */
const NEVER_IN_A_HELD_OR_MARKED_TURN: ReadonlySet<string> = new Set(
  ['accounts_usage', 'accounts_probe', 'accounts_usage_breakdown'].map(inSessionToolName)
);

/** `chat_send`, refused only in a turn held for a stranger (DOR-3390). */
const CHAT_SEND_QUALIFIED = inSessionToolName(CHAT_SEND_TOOL);

/** What the hook answers when it lets a call run. */
const ALLOW = {
  hookSpecificOutput: {
    hookEventName: 'PreToolUse' as const,
    permissionDecision: 'allow' as const,
    permissionDecisionReason: 'DorkOS runs its own safe tools without asking.',
  },
};

/** What the hook answers when a schedule's approved rule covers a connector read (DOR-4832). */
const ALLOW_APPROVED_READ = {
  hookSpecificOutput: {
    hookEventName: 'PreToolUse' as const,
    permissionDecision: 'allow' as const,
    permissionDecisionReason: 'A person approved this exact read for this schedule.',
  },
};

/**
 * Whether one of this turn's approved connector reads covers the call, with its audit row written
 * first. Never throws: any doubt leaves the call to the rest of the hook.
 */
function approvedReadRuns(
  session: NeverAskSession,
  hookInput: PreToolUseHookInput,
  input: Record<string, unknown>,
  audit: AuditToolHookOptions
): boolean {
  try {
    const read = approvedReadFor(session, hookInput.tool_name, input, hookInput.mcp_server);
    return (
      read !== null &&
      recordApprovedConnectorRead(audit, {
        // The canonical id once a first turn's rekey has landed, as the other per-call hooks use.
        sessionId: session.sdkSessionId || audit.sessionId,
        toolCallId: hookInput.tool_use_id,
        rule: read.rule,
      })
    );
  } catch {
    return false;
  }
}

/**
 * What the hook answers when a marked turn asks for its own grants at Never ask (DOR-4832). Claude
 * Code's own refusal names only the mode, so a run could not tell that a read earlier in the turn
 * (a room's canvas, a connected app) was why. It also beats an allow rule in the agent's folder
 * that names these tools, which used to let them run in a marked turn: DOR-3205 meant them not to.
 */
const DENY_OWN_GRANTS_MARKED = {
  hookSpecificOutput: {
    hookEventName: 'PreToolUse' as const,
    permissionDecision: 'deny' as const,
    permissionDecisionReason:
      'Something this run already read may carry words from outside the team, so it can’t list ' +
      'its connected accounts now. List them first, before reading a room, a canvas or a ' +
      'connected app.',
  },
};

/**
 * Whether a Never ask call to an own-grant read was refused only because the turn is marked, so
 * the hook can say so (DOR-4832). Every other refusal still answers nothing.
 *
 * @param session - The session's chosen mode and both ceilings.
 * @param toolName - The tool the model called.
 * @param mcpServer - The serving server's provenance, from the hook input.
 * @param isMarked - Whether the running turn is marked; a throw counts as yes.
 */
function ownGrantsRefusedForTheMark(
  session: NeverAskSession,
  toolName: string,
  mcpServer: ToolApprovalContext['mcpServer'],
  isMarked: () => boolean
): boolean {
  return (
    gatePermissionMode(session) === NEVER_ASK_MODE_ID &&
    mcpServer?.source === 'sdk' &&
    OWN_CONNECTION_READS_QUALIFIED.has(toolName) &&
    yesOrDoubtful(isMarked)
  );
}

/**
 * The two outside-words checks a launch hands {@link createNeverAskHook}, each read at call time
 * so a first-turn rekey never strands it on the request id: the turn's marks, and the wider
 * DOR-4029 test memory and `chat_send` use (`chatReadOutsideWords`, DOR-3971).
 *
 * @param session - The live session; its canonical id is read per call.
 * @param sessionId - The id the turn was sent under, until the canonical one is known.
 * @param agentPath - The turn's agent home, when it has one.
 */
export function turnOutsideChecks(
  session: { sdkSessionId?: string },
  sessionId: string,
  agentPath: string | null | undefined
): [isMarked: () => boolean, readOutsideWords: () => boolean] {
  const id = () => session.sdkSessionId ?? sessionId;
  const home = agentPath ?? undefined;
  return [() => marksHold(marksOf(id(), home)), () => chatReadOutsideWords(id(), home)];
}

/**
 * Whether DorkOS lets this call run unasked at Never ask, or, for the named status reads, at the
 * levels in `STATUS_READ_MODES` (`statusReadRunsUnasked`). Never throws.
 *
 * @param session - The session's chosen mode and both ceilings.
 * @param toolName - The tool the model called.
 * @param input - Its arguments.
 * @param mcpServer - The serving server's provenance, from the hook input.
 * @param resolveIdentity - The memoized session-identity resolver.
 * @param log - Where a failed lookup is reported.
 * @param isMarked - Whether the running turn read words DorkOS can't vouch for
 *   (its marks, `marksOf`), which a room turn can be without any ceiling.
 * @param readOutsideWords - Whether the chat read words from outside the team by the wider
 *   DOR-4029 test (`chatReadOutsideWords`): its marks, a room turn's note, or a launch from a chat
 *   binding, an outside sender or a connector event. Read at call time; a throw counts as yes.
 *   Absent, it counts as yes too, so a caller that forgets it gets no status read (Security S3).
 */
export async function neverAskAllows(
  session: NeverAskSession,
  toolName: string,
  input: Record<string, unknown>,
  mcpServer: ToolApprovalContext['mcpServer'],
  resolveIdentity: () => Promise<unknown>,
  log: ToolGateLogger,
  isMarked: () => boolean = () => false,
  readOutsideWords: () => boolean = () => true
): Promise<boolean> {
  // The status reads also run at Ask first and Accept edits (DOR-4601), by their own rule.
  if (NEVER_ASK_STATUS_READS_QUALIFIED.has(toolName)) {
    return statusReadRunsUnasked(session, toolName, mcpServer, isMarked, readOutsideWords);
  }
  if (gatePermissionMode(session) !== NEVER_ASK_MODE_ID) return false;
  // Proven, not assumed: an absent source is NOT the host here.
  if (mcpServer?.source !== 'sdk') return false;
  if (!DORKOS_AGENT_TOOLS.has(toolName)) return false;
  if (toolName === CHAT_SEND_QUALIFIED) {
    // A held turn (a network sign-in's) passes nothing on.
    if (heldForOutsider(session)) return false;
  } else if (NEVER_IN_A_HELD_OR_MARKED_TURN.has(toolName)) {
    if (ceilingOn(session) !== 'none') return false;
    if (yesOrDoubtful(isMarked)) return false;
  } else if (OWN_CONNECTION_READS_QUALIFIED.has(toolName)) {
    // The agent's own grants (DOR-3205) run in a turn another of our agents holds, but not in
    // one that read an outsider's words: the gate refuses a carried mark, this the turn's own.
    if (yesOrDoubtful(isMarked)) return false;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timedOut = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), NEVER_ASK_HOOK_TIMEOUT_MS);
    });
    return await Promise.race([
      dorkosAutoAllows(session, toolName, input, mcpServer, resolveIdentity, log),
      timedOut,
    ]);
  } catch (err) {
    log.info('[NeverAsk] could not decide; leaving the call refused', {
      toolName,
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * The hook. Answers `allow` only when {@link neverAskAllows} says so, and
 * nothing otherwise.
 *
 * @param session - The session's chosen mode and both ceilings.
 * @param resolveIdentity - The memoized session-identity resolver `canUseTool` uses.
 * @param log - Where a failed lookup is reported.
 * @param isMarked - Whether the running turn is marked, read at call time.
 * @param readOutsideWords - Whether the chat read outside words by the DOR-4029 test, read at
 *   call time; bounds the status reads. Absent, it counts as yes (fails closed, Security S3).
 * @param audit - The turn the audit log names; a schedule's approved connector reads run only
 *   with it, each with its own row (DOR-4832). Absent, none run.
 */
export function createNeverAskHook(
  session: NeverAskSession,
  resolveIdentity: () => Promise<unknown>,
  log: ToolGateLogger,
  isMarked: () => boolean = () => false,
  readOutsideWords: () => boolean = () => true,
  audit?: AuditToolHookOptions
): HookCallback {
  return async (hookInput) => {
    if (hookInput.hook_event_name !== 'PreToolUse') return {};
    const input =
      hookInput.tool_input !== null && typeof hookInput.tool_input === 'object'
        ? (hookInput.tool_input as Record<string, unknown>)
        : {};
    if (audit && approvedReadRuns(session, hookInput, input, audit)) return ALLOW_APPROVED_READ;
    const allowed = await neverAskAllows(
      session,
      hookInput.tool_name,
      input,
      hookInput.mcp_server,
      resolveIdentity,
      log,
      isMarked,
      readOutsideWords
    );
    if (allowed) return ALLOW;
    if (!ownGrantsRefusedForTheMark(session, hookInput.tool_name, hookInput.mcp_server, isMarked)) {
      return {};
    }
    // Refused for the mark: on the record (spec `fewer-asks` §5.3).
    reportMarkRefused(audit?.sessionId ?? hookInput.session_id, hookInput.tool_name, 'never-ask');
    return DENY_OWN_GRANTS_MARKED;
  };
}

/**
 * The `PreToolUse` entry for {@link createNeverAskHook}, on DorkOS's own tools only. It fails
 * closed (`failClosed`, `mcp-tool-guards.ts`).
 *
 * @param args - The arguments {@link createNeverAskHook} takes.
 */
export function neverAskMatcher(
  ...args: Parameters<typeof createNeverAskHook>
): HookCallbackMatcher {
  return failClosed({
    matcher: `^${IN_SESSION_TOOL_PREFIX}`,
    hooks: [createNeverAskHook(...args)],
  });
}

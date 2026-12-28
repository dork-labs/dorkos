/**
 * Records the tools a Claude Code helper agent uses (spec `audit-trail` PR3).
 *
 * The audit record of runtime tool calls (`runtimes/shared/tools/record-tool-use.ts`)
 * reads the turn's stream. A helper agent (the `Task`/`Agent` tool) runs its
 * own tools, and the stream mappers drop every message that carries a
 * `parent_tool_use_id`, so those calls never reach that reader. Claude Code
 * still runs its `PostToolUse` and `PostToolUseFailure` hooks for them, with
 * the helper's `agent_id` on the input. These hooks record exactly those calls,
 * through the same settle-once path, credited to the agent whose session ran
 * the helper. A call on the main thread is the stream's to record; the hooks
 * leave it alone.
 *
 * Observe-only: every hook answers `{}`, so no tool is held, changed or
 * refused by this. The outside-text re-check that rides the same registrations
 * may mark the turn, which holds what the turn does next, never this call.
 *
 * @module services/runtimes/claude-code/audit-tool-hooks
 */
import type { HookCallback, HookCallbackMatcher } from '@anthropic-ai/claude-agent-sdk';
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import type { AuditActor } from '@dorkos/shared/audit-schemas';
import { spaceTurns } from '@dorkos/shared/space-turn-port';
import { recordRuntimeToolCall } from '../shared/tools/record-tool-use.js';
import { logger } from '../../../lib/logger.js';
import type { ShellRefusalRecorder } from './shell-guard/shell-path-guard.js';
import { OUTSIDE_TEXT_AFTER } from './tool-gate/outside-text-hook.js';
import { UNCLEAR_AUDIT_WORDS } from './shell-guard/refusal-words.js';
import type { ShellRefusalVerdict } from './shell-guard/verdict.js';
import { recordHeldFolderRefusal, type FolderHold } from './folder-settings/dev-link-deny.js';

/** What the hooks need to know about the turn that launched the process. */
export interface AuditToolHookOptions {
  /** The DorkOS session the helper runs inside. */
  sessionId: string;
  /** The launching turn's folder and agent, which name who the helper works for. */
  turn: Pick<MessageOpts, 'cwd' | 'forAgent' | 'roomTurn'>;
}

/** A tool's input as text, the shape the target reader takes. */
function inputText(input: unknown): string {
  if (typeof input === 'string') return input;
  try {
    return JSON.stringify(input ?? {});
  } catch {
    return '';
  }
}

/**
 * The hook that records one helper tool call when it finishes.
 *
 * @param options - The session and the launching turn.
 */
export function createAuditToolHook(options: AuditToolHookOptions): HookCallback {
  // Who the helper works for is fixed for the process, so it is looked up once.
  let actor: AuditActor | undefined;
  return async (hookInput) => {
    try {
      if (
        (hookInput.hook_event_name === 'PostToolUse' ||
          hookInput.hook_event_name === 'PostToolUseFailure') &&
        hookInput.agent_id
      ) {
        actor ??= spaceTurns().toolCalls.actorOf('claude-code', options.turn);
        if (actor) {
          const failed = hookInput.hook_event_name === 'PostToolUseFailure';
          recordRuntimeToolCall(
            {
              runtime: 'claude-code',
              sessionId: options.sessionId,
              toolCallId: hookInput.tool_use_id,
              name: hookInput.tool_name,
              input: inputText(hookInput.tool_input),
              actor,
              helperId: hookInput.agent_id,
            },
            failed ? 'failed' : 'ok',
            failed ? hookInput.error : undefined
          );
        }
      }
    } catch (err) {
      // Recording is never worth a tool call.
      logger.warn('[audit] could not record a helper tool call', { err });
    }
    return {};
  };
}

/**
 * Why each refused shell command is in the audit log. One per verdict: a check that never started
 * was once recorded as a setup-file write (DOR-4304).
 */
const SHELL_REFUSAL_REASONS: Record<ShellRefusalVerdict, string> = {
  writes: 'Refused: It changes an agent’s setup files or another protected file.',
  unreadable: 'Refused: Too long or complex to check.',
  unclear: 'Refused: Couldn’t tell which file it writes.',
  failed: 'Refused: The check couldn’t finish reading it.',
  'no-check': 'Refused: The check couldn’t start.',
};

/** Why a held turn was held, as a refusal's audit line names it (DOR-5023). */
const HELD_BY_WORDS: Record<FolderHold, string> = {
  mark: 'this turn read words from someone other than you',
  note: 'this turn read words someone passed on from outside your team',
  stranger: 'this turn was started by someone this chat doesn’t know',
  background: 'this turn continues work from an earlier turn that had less permission',
  limit: 'this turn runs with less permission than this chat allows',
};

/**
 * The audit line for a write a held turn was refused, into a folder whose code runs without a
 * click: one fixed line per hold, so the record shows what was stopped and why (DOR-5023).
 *
 * @param heldBy - What held the turn.
 * @internal Exported for testing.
 */
export function heldRefusalReason(heldBy: FolderHold): string {
  return `Refused: It changes a folder whose code runs without asking, and ${HELD_BY_WORDS[heldBy]}.`;
}

/**
 * What the person is told in the chat when DorkOS declines a held turn's edit there, with the
 * same reason as its audit line ({@link heldRefusalReason}).
 *
 * @param heldBy - What held the turn.
 */
export function heldEditNotice(heldBy: FolderHold): string {
  return `DorkOS declined this edit: it changes a folder whose code runs without asking, and ${HELD_BY_WORDS[heldBy]}.`;
}

/**
 * The audit line for a held turn's request to run outside its sandbox, which DorkOS declines
 * rather than asking the person (DOR-5023, Security).
 *
 * @param heldBy - What held the turn.
 */
export function heldEscalationReason(heldBy: FolderHold): string {
  return `Refused: It asks to run outside its sandbox, and ${HELD_BY_WORDS[heldBy]}.`;
}

/**
 * What the person is told in the chat when DorkOS declines a held turn's request to run outside
 * its sandbox, with the same reason as its audit line ({@link heldEscalationReason}).
 *
 * @param heldBy - What held the turn.
 */
export function heldEscalationNotice(heldBy: FolderHold): string {
  return `DorkOS declined this request: it asks to run outside its sandbox, and ${HELD_BY_WORDS[heldBy]}.`;
}

/**
 * What the person is told in the chat when DorkOS stops a turn because it was marked as one that
 * read outside words while it ran (the only hold that lands mid-turn): why, and that sending again
 * goes on with those folders read-only.
 */
export const HELD_TURN_STOPPED_NOTICE =
  'DorkOS stopped this turn: it read words from someone other than you. Send your message ' +
  'again to go on. Folders whose code runs without asking are read-only from here.';

/**
 * Records what DorkOS did to a held turn as a whole (DOR-5023): the folders it made read-only
 * when the turn launched, or the turn it stopped when a hold landed while it ran.
 *
 * @param runtime - The turn's runtime.
 * @param turn - The turn's session, folder and agent, which name who the turn was for.
 * @param event - What happened, and what held the turn.
 */
export function recordHeldTurn(
  runtime: string,
  turn: { sessionId: string } & Pick<MessageOpts, 'cwd' | 'forAgent' | 'roomTurn'>,
  event:
    | { kind: 'launched'; heldBy: FolderHold; folders: number }
    | { kind: 'stopped'; heldBy: FolderHold }
): void {
  try {
    const actor = spaceTurns().toolCalls.actorOf(runtime, turn);
    if (!actor) return;
    const why = HELD_BY_WORDS[event.heldBy];
    const folders = event.kind === 'launched' && event.folders === 1 ? 'folder' : 'folders';
    spaceTurns().toolCalls.recordTurnEvent({
      runtime,
      sessionId: turn.sessionId,
      actor,
      ...(event.kind === 'launched'
        ? {
            action: 'runtime.held_folders',
            operation: 'modify',
            outcome: 'ok',
            summary: `Made ${event.folders} ${folders} read-only for this turn`,
            reason: `Read-only: ${event.folders} ${folders} whose code runs without asking, because ${why}.`,
          }
        : {
            action: 'runtime.held_turn_stopped',
            operation: 'execute',
            outcome: 'refused',
            summary: 'Stopped this turn',
            reason: `Stopped: ${why} while it ran. From the next turn, folders whose code runs without asking are read-only.`,
          }),
    });
  } catch (err) {
    // What DorkOS did stands whether or not it could be written down.
    logger.warn('[audit] could not record a held turn', { err, runtime });
  }
}

/**
 * Records a connector read a schedule's approved rule let run at Never ask (DOR-4832), naming the
 * rule, so anyone reading the log sees which approval let it through.
 *
 * @param options - The launching turn.
 * @param call - The call: the session it runs in now, its tool call id, and the rule it matched.
 * @returns Whether the row was written. The hook lets the read run only when it was.
 */
export function recordApprovedConnectorRead(
  options: AuditToolHookOptions,
  call: { sessionId: string; toolCallId: string; rule: string }
): boolean {
  try {
    const actor = spaceTurns().toolCalls.actorOf('claude-code', options.turn);
    if (!actor) return false;
    // Its own question: only a row already written answers `true`. No row, no read.
    return spaceTurns().toolCalls.recordApprovedRead({
      runtime: 'claude-code',
      sessionId: call.sessionId,
      actor,
      action: 'runtime.approved_read_allowed',
      operation: 'access',
      outcome: 'ok',
      summary: 'Let a connected-app read run that a person approved for this schedule',
      reason: `Allowed by the schedule's approved rule ${call.rule} (tool call ${call.toolCallId}).`,
    });
  } catch (err) {
    // No record, no read: the approval is only good with its row in the log.
    logger.warn('[audit] could not record an approved connector read', { err });
    return false;
  }
}

/**
 * Records a shell command the guard refused (DOR-3300), main thread and helper alike: the refusal
 * is the record, whichever route reports the call next finds it settled.
 *
 * @param options - The session and the launching turn.
 */
export function createShellRefusalRecorder(options: AuditToolHookOptions): ShellRefusalRecorder {
  return ({ toolName, toolUseId, command, agentId, verdict, why, heldBy }) => {
    recordHeldFolderRefusal(options.sessionId, toolName, heldBy);
    try {
      const actor = spaceTurns().toolCalls.actorOf('claude-code', options.turn);
      if (!actor) return;
      recordRuntimeToolCall(
        {
          runtime: 'claude-code',
          sessionId: options.sessionId,
          toolCallId: toolUseId,
          name: toolName,
          input: inputText({ command }),
          actor,
          ...(agentId ? { helperId: agentId } : {}),
        },
        'refused',
        // A fixed line per reason, so refusals can be counted by why; never the command.
        heldBy
          ? heldRefusalReason(heldBy)
          : verdict === 'unclear' && why
            ? `${SHELL_REFUSAL_REASONS.unclear.slice(0, -1)}: ${UNCLEAR_AUDIT_WORDS[why]}.`
            : SHELL_REFUSAL_REASONS[verdict]
      );
    } catch (err) {
      // The refusal stands whether or not it could be written down.
      logger.warn('[audit] could not record a refused shell command', { err, verdict });
    }
  };
}

/** Writes one refused file-tool call to the audit log. */
export type FileRefusalRecorder = (call: {
  toolName: string;
  toolUseId: string;
  input: unknown;
  agentId?: string;
  /** What held the turn, when it could be read. */
  heldBy?: FolderHold;
}) => void;

/**
 * Records a file-tool write a held turn was refused (DOR-5023, Security): a write into a folder
 * whose code runs with no click. Recorded as `refused`, as a refused shell command is, so the record
 * shows what was stopped; the stream would otherwise record it as a failed call with no reason.
 *
 * @param options - The session and the launching turn.
 */
export function createFileRefusalRecorder(options: AuditToolHookOptions): FileRefusalRecorder {
  return ({ toolName, toolUseId, input, agentId, heldBy }) => {
    recordHeldFolderRefusal(options.sessionId, toolName, heldBy);
    try {
      const actor = spaceTurns().toolCalls.actorOf('claude-code', options.turn);
      if (!actor) return;
      recordRuntimeToolCall(
        {
          runtime: 'claude-code',
          sessionId: options.sessionId,
          toolCallId: toolUseId,
          name: toolName,
          input: inputText(input),
          actor,
          ...(agentId ? { helperId: agentId } : {}),
        },
        'refused',
        heldBy ? heldRefusalReason(heldBy) : SHELL_REFUSAL_REASONS.writes
      );
    } catch (err) {
      // The refusal stands whether or not it could be written down.
      logger.warn('[audit] could not record a refused file write', { err });
    }
  };
}

/**
 * Records one tool call a runtime's own guard refused, as `refused` with a fixed reason, for a
 * runtime with no hooks of its own (OpenCode, DOR-5023): the refusal is the record.
 *
 * @param runtime - The runtime that refused it.
 * @param turn - The turn's session, folder and agent, which name who the call was for.
 * @param call - The refused call.
 * @param call.toolCallId - Its id.
 * @param call.toolName - Its tool.
 * @param call.input - Its input, as the runtime gave it.
 * @param reason - The fixed line the record carries.
 * @param heldBy - What held the turn, when a held folder refused it: a mark's hold is recorded too.
 */
export function recordRuntimeRefusal(
  runtime: string,
  turn: { sessionId: string } & Pick<MessageOpts, 'cwd' | 'forAgent' | 'roomTurn'>,
  call: { toolCallId: string; toolName: string; input: unknown },
  reason: string,
  heldBy?: FolderHold
): void {
  recordHeldFolderRefusal(turn.sessionId, call.toolName, heldBy);
  try {
    const actor = spaceTurns().toolCalls.actorOf(runtime, turn);
    if (!actor) return;
    recordRuntimeToolCall(
      {
        runtime,
        sessionId: turn.sessionId,
        toolCallId: call.toolCallId,
        name: call.toolName,
        input: inputText(call.input),
        actor,
      },
      'refused',
      reason
    );
  } catch (err) {
    // The refusal stands whether or not it could be written down.
    logger.warn('[audit] could not record a refused tool call', { err, runtime });
  }
}

/**
 * The `PostToolUse` and `PostToolUseFailure` registrations, matching every
 * tool: a helper may run any of them. Beside the record, a room's file read the
 * outside-text hook tied to its post is checked again once the call has run
 * (`tool-gate/outside-text-hook.ts`, spec `fewer-asks` §8.2.1); it needs the same
 * two events, so it rides the same registrations.
 *
 * @param options - The session and the launching turn.
 */
export function auditToolHookMatchers(options: AuditToolHookOptions): {
  PostToolUse: HookCallbackMatcher[];
  PostToolUseFailure: HookCallbackMatcher[];
} {
  const hook = createAuditToolHook(options);
  return {
    PostToolUse: [{ hooks: [hook] }, OUTSIDE_TEXT_AFTER],
    PostToolUseFailure: [{ hooks: [hook] }, OUTSIDE_TEXT_AFTER],
  };
}

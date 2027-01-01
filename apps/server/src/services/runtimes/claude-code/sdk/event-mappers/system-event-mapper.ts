import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { StreamEvent, MemoryRecallEvent } from '@dorkos/shared/types';
import type { AgentSession, ToolState } from '../../agent-types.js';
import { logger } from '../../../../../lib/logger.js';
import { keySourceBillsPerToken } from '../../messaging/per-token-billing.js';
import { takeToolCommand } from '../turn-work-stop.js';

/** Hook events that correlate to a specific tool call and render inside ToolCallCard. */
const TOOL_CONTEXTUAL_HOOK_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'PostToolUseFailure']);

/**
 * The coarse kind DorkOS draws for a CLI task (spec `warm-process-lifecycle`
 * D8). `local_agent` is a helper and `local_bash` a shell, a Monitor's command
 * included; every other type — a Workflow, a backgrounded MCP task, one a newer
 * CLI adds — is `other`, which shows its own label. A CLI that names no type keeps the old
 * rule: a task carrying a session id is a helper.
 *
 * @param runtimeTaskType - The CLI's `task_type`, when it sent one
 * @param hasSessionId - Whether the task message carried a session id
 */
function taskKindOf(
  runtimeTaskType: string | undefined,
  hasSessionId: boolean
): 'agent' | 'bash' | 'other' {
  if (runtimeTaskType === 'local_agent') return 'agent';
  if (runtimeTaskType === 'local_bash') return 'bash';
  if (runtimeTaskType) return 'other';
  return hasSessionId ? 'agent' : 'bash';
}

/**
 * Map a `system` SDK message (init plus every subtype) to zero or more StreamEvents.
 *
 * Covers session init, background-task lifecycle, status, memory recall, compaction,
 * SDK session-state changes, MCP elicitation completion, API retries, and hook events.
 * Mutates `session` (sdkSessionId/hasStarted/memoryPaths) and reads `toolState` for hook
 * correlation. Unknown subtypes are logged for diagnostics and yield nothing.
 *
 * @param message - The `system` SDK message to map.
 * @param session - In-memory session state (mutated for init and memory recall).
 * @param sessionId - DorkOS session identifier (stamped onto init session_status).
 * @param toolState - Mutable tool tracking state, read for hook tool-call correlation.
 */
export async function* mapSystemEvent(
  message: SDKMessage,
  session: AgentSession,
  sessionId: string,
  toolState: ToolState
): AsyncGenerator<StreamEvent> {
  // Handle system/init messages
  if ('subtype' in message && message.subtype === 'init') {
    session.sdkSessionId = message.session_id;
    // A query that starts a brand-new transcript starts its running usage
    // totals at zero, so the ledger those totals are differenced against is
    // known to be empty. A resumed one may carry totals from turns this process
    // never saw, so its ledger is left as it is (see `sdk/turn-usage.ts`).
    if (!session.hasStarted) session.usageLedger = {};
    session.hasStarted = true;
    // The binary says which credential pays: it overrides the launch's guess
    // from the environment (spec `claude-account-fleet` §6 U).
    const apiKeySource = (message as Record<string, unknown>).apiKeySource;
    session.sdkReportedBilling = undefined;
    if (typeof apiKeySource === 'string') {
      session.launchedPerToken = keySourceBillsPerToken(apiKeySource);
      session.sdkReportedBilling =
        session.launchedAccountRoot === undefined ||
        !['none', 'oauth', 'ANTHROPIC_API_KEY', 'user', 'project', 'org'].includes(apiKeySource)
          ? undefined
          : { root: session.launchedAccountRoot, perToken: session.launchedPerToken };
    }
    const initModel = (message as Record<string, unknown>).model as string | undefined;
    if (initModel) {
      yield {
        type: 'session_status',
        data: { sessionId, model: initModel },
      };
    }
    return;
  }

  // Handle background task lifecycle messages (task_started, task_progress, task_notification)
  if ('subtype' in message) {
    if (message.subtype === 'task_started') {
      const msg = message as Record<string, unknown>;
      const ambient = msg.ambient as boolean | undefined;
      // `spawn_depth` and `is_backgrounded` (SDK 0.3.238+) are read here and go
      // no further. Neither earns a place on the wire: the subagent depth cap is
      // 1, so `spawn_depth` is a constant, and whether the spawning tool call
      // blocked is a fact about the runtime's own bookkeeping that changes
      // nothing a person would do. They stay a debug line so a support session
      // can still see them (spec `ambient-background-tasks`, decision 9).
      logger.debug(
        'Background task %s started (ambient=%s, is_backgrounded=%s, spawn_depth=%s)',
        msg.task_id,
        ambient ?? false,
        msg.is_backgrounded,
        msg.spawn_depth
      );
      // This turn's work, for a Stop to end (DOR-3285): a background shell was
      // seen to outlive the CLI's interrupt. Subagents stay the CLI's to stop;
      // a task with no type is treated as a shell. Its command rides along, for
      // the line a Stop leaves when the task will not end.
      const shellCommand =
        msg.task_type !== 'local_agent' ? takeToolCommand(session, msg.tool_use_id) : undefined;
      if (shellCommand !== undefined) session.turnTaskIds?.set(msg.task_id as string, shellCommand);
      const runtimeTaskType = typeof msg.task_type === 'string' ? msg.task_type : undefined;
      const taskType = taskKindOf(runtimeTaskType, Boolean(message.session_id));
      yield {
        type: 'background_task_started',
        data: {
          taskId: msg.task_id as string,
          taskType,
          ...(runtimeTaskType ? { runtimeTaskType } : {}),
          startedAt: Date.now(),
          // The PARENT chat's id: a `task_started` message carries the session that started the
          // task, not the helper's. The helper is `task_id`, its hooks' `agent_id` (C11-3).
          subagentSessionId: message.session_id,
          // A shell's or a Monitor's command, when known; a helper has none.
          command:
            taskType !== 'agent'
              ? ((msg.command as string | undefined) ?? (shellCommand || undefined))
              : undefined,
          toolUseId: msg.tool_use_id as string | undefined,
          description: msg.description as string,
          // Forwarded only when the runtime said so: absent means not
          // housekeeping, and every other runtime leaves it absent.
          ...(ambient !== undefined ? { ambient } : {}),
        },
      };
      return;
    }

    if (message.subtype === 'task_progress') {
      const msg = message as Record<string, unknown>;
      const usage = msg.usage as { tool_uses: number; duration_ms: number };
      yield {
        type: 'background_task_progress',
        data: {
          taskId: msg.task_id as string,
          toolUses: usage.tool_uses,
          lastToolName: msg.last_tool_name as string | undefined,
          durationMs: usage.duration_ms,
          summary: msg.summary as string | undefined,
        },
      };
      return;
    }

    if (message.subtype === 'task_notification') {
      const msg = message as Record<string, unknown>;
      const usage = msg.usage as { tool_uses: number; duration_ms: number } | undefined;
      const ambient = msg.ambient as boolean | undefined;
      const taskId = msg.task_id as string;
      const status = msg.status as 'completed' | 'failed' | 'stopped';
      session.turnTaskIds?.delete(taskId);
      yield {
        type: 'background_task_done',
        data: {
          taskId,
          status,
          summary: msg.summary as string | undefined,
          toolUses: usage?.tool_uses,
          durationMs: usage?.duration_ms,
          ...(ambient !== undefined ? { ambient } : {}),
        },
      };
      // A command a Stop could not end has now ended: tell the stopped turn's
      // line, which is still saying it runs (DOR-3285).
      if (session.leftRunningTasks?.delete(taskId)) {
        yield { type: 'work_left_ended', data: { taskId, status } };
      }
      return;
    }

    // Handle system status messages. Compaction lifecycle maps to the
    // runtime-agnostic `operation_progress` contract (DOR-110): the in-flight
    // `status: 'compacting'` opens an indeterminate operation (the SDK exposes no
    // percent — parity with the CLI's own indeterminate bar), and the resolving
    // status carrying `compact_result`/`compact_error` closes it done/failed.
    // Every OTHER status (`'requesting'`, permission-mode changes, generic
    // tokens) stays on the generic `system_status` channel.
    if (message.subtype === 'status') {
      const msg = message as Record<string, unknown>;
      const status = msg.status as string | undefined;
      const text = (msg.body as string) ?? (msg.message as string) ?? '';
      const compactResult = msg.compact_result as 'success' | 'failed' | undefined;
      const compactError = msg.compact_error as string | undefined;

      // Compaction start.
      if (status === 'compacting') {
        yield {
          type: 'operation_progress',
          data: {
            operation: 'compaction',
            state: 'started',
            determinate: false,
            message: 'Compacting context…',
          },
        };
        return;
      }

      // Compaction resolution. Success ALSO fires a separate `compact_boundary`
      // (the durable transcript row); this `done` just clears the live strip.
      // Failure fires NO boundary, so this `failed` carries the error surface.
      if (compactResult !== undefined) {
        yield {
          type: 'operation_progress',
          data: {
            operation: 'compaction',
            state: compactResult === 'failed' ? 'failed' : 'done',
            determinate: false,
            ...(compactError ? { error: compactError } : {}),
          },
        };
        return;
      }

      // Generic (non-compaction) status.
      if (text || status) {
        yield {
          type: 'system_status',
          data: {
            message: text || (status ? `Status: ${status}` : ''),
            ...(status ? { status } : {}),
          },
        };
      }
      return;
    }

    // Handle memory recall events (SDK 0.2.105+)
    if (message.subtype === 'memory_recall') {
      const msg = message as Record<string, unknown>;
      const mode = msg.mode as MemoryRecallEvent['mode'];
      const memories = (msg.memories as MemoryRecallEvent['memories'] | undefined) ?? [];
      const paths = memories.map((m) => m.path).filter((p): p is string => Boolean(p));
      if (paths.length > 0) {
        session.memoryPaths = Array.from(new Set([...(session.memoryPaths ?? []), ...paths]));
      }
      yield {
        type: 'memory_recall',
        data: { mode, memories },
      };
      return;
    }

    // Handle compact boundary (context window compaction occurred). Forward the
    // SDK's `compact_metadata` (camelCased) so a renderer can show "Compacted —
    // N tokens summarized (manual/auto)". Each field is forwarded only when
    // present, so a malformed boundary still validates as `{}` (DOR-108).
    if (message.subtype === 'compact_boundary') {
      const meta = (message as Record<string, unknown>).compact_metadata as
        | {
            trigger?: 'manual' | 'auto';
            pre_tokens?: number;
            post_tokens?: number;
            duration_ms?: number;
          }
        | undefined;
      yield {
        type: 'compact_boundary',
        data: {
          ...(meta?.trigger !== undefined ? { trigger: meta.trigger } : {}),
          ...(meta?.pre_tokens !== undefined ? { preTokens: meta.pre_tokens } : {}),
          ...(meta?.post_tokens !== undefined ? { postTokens: meta.post_tokens } : {}),
          ...(meta?.duration_ms !== undefined ? { durationMs: meta.duration_ms } : {}),
        },
      };
      return;
    }

    // Mid-session command-list changes (`commands_changed`) replace the runtime
    // command cache so `/api/commands` stays fresh without a restart. That update
    // needs the RuntimeCache, which this pure mapper does not hold, so it is wired
    // in the message-sender stream loop (DOR-108). Swallow here to keep the
    // unhandled-subtype debug log quiet.
    if (message.subtype === 'commands_changed') {
      return;
    }

    // Handle SDK session state changes (idle/running/requires_action)
    if (message.subtype === 'session_state_changed') {
      const msg = message as Record<string, unknown>;
      const state = msg.state as 'idle' | 'running' | 'requires_action';
      yield {
        type: 'session_state_changed' as const,
        data: { state },
      };
      return;
    }

    // Handle MCP elicitation completion (URL-mode auth confirmed by MCP server)
    if (message.subtype === 'elicitation_complete') {
      const msg = message as Record<string, unknown>;
      yield {
        type: 'elicitation_complete',
        data: {
          serverName: msg.mcp_server_name as string,
          elicitationId: msg.elicitation_id as string,
        },
      };
      return;
    }

    // Handle API retry events (SDK 0.2.77+)
    if (message.subtype === 'api_retry') {
      const msg = message as Record<string, unknown>;
      yield {
        type: 'api_retry',
        data: {
          attempt: msg.attempt as number,
          maxRetries: msg.max_retries as number,
          retryDelayMs: msg.retry_delay_ms as number,
          errorStatus: (msg.error_status as number) ?? null,
        },
      };
      return;
    }

    // Handle classifier/SDK tool denials (e.g. auto-mode safety classifier, or a
    // BACKGROUNDED subagent's call the CLI auto-denies — `decision_reason_type:
    // 'asyncAgent'`). The SDK resolves these before `canUseTool` is reached, so
    // we surface them as a read-only denial chip rather than an approval card.
    //
    // `agent_id` is carried because it is the only thing that makes the chip
    // legible in the case DOR-795 was filed for: a detached child's tools are
    // denied inside a transcript the reader never opens, so a chip that could not
    // say WHICH child lost WHAT tool reported a blocked session and named no
    // cause. It rides all the way to the part (`PermissionDeniedPart.agentId`).
    if (message.subtype === 'permission_denied') {
      const msg = message as Record<string, unknown>;
      yield {
        type: 'permission_denied',
        data: {
          toolCallId: msg.tool_use_id as string,
          toolName: msg.tool_name as string,
          reasonType: msg.decision_reason_type as string | undefined,
          reason: msg.decision_reason as string | undefined,
          message: msg.message as string,
          agentId: msg.agent_id as string | undefined,
        },
      };
      return;
    }

    // Live thinking-token estimate emitted during the redacted/omitted thinking phase
    // (the API streams only pings, so the SDK digests their token estimates into this
    // message). We render thinking from `thinking_delta` text instead — and force
    // `display: 'summarized'` so that text actually streams (see thinking-config.ts) —
    // so these carry no UI value here. Swallow them to keep the catch-all log quiet.
    //
    // Swallowed here, but NOT ignored upstream. Since claude-agent-sdk 0.3.260 the
    // frame carries the `user_message_uuid` of the message whose turn is thinking,
    // and `sessions/session-turn-windows.ts` reads it as proof that a steered
    // message's turn has STARTED before it has said a word — the one signal that
    // keeps a long thinking turn inside the window the person is watching
    // (`provesSteeredTurnBegan`). Attribution happens where turns are cut, not here:
    // this mapper emits no event for the frame, so it has no turn to attribute it to.
    if (message.subtype === 'thinking_tokens') {
      return;
    }

    // Handle hook lifecycle events
    if (message.subtype === 'hook_started') {
      const msg = message as Record<string, unknown>;
      const hookEvent = msg.hook_event as string;
      const isToolContextual = TOOL_CONTEXTUAL_HOOK_EVENTS.has(hookEvent);

      if (isToolContextual) {
        yield {
          type: 'hook_started',
          data: {
            hookId: msg.hook_id as string,
            hookName: msg.hook_name as string,
            hookEvent,
            toolCallId: toolState.currentToolId || null,
          },
        };
      } else {
        yield {
          type: 'system_status',
          data: { message: `Running hook "${msg.hook_name as string}"…` },
        };
      }
      return;
    }

    if (message.subtype === 'hook_progress') {
      const msg = message as Record<string, unknown>;
      const hookEvent = msg.hook_event as string;
      const isToolContextual = TOOL_CONTEXTUAL_HOOK_EVENTS.has(hookEvent);

      if (isToolContextual) {
        yield {
          type: 'hook_progress',
          data: {
            hookId: msg.hook_id as string,
            stdout: msg.stdout as string,
            stderr: msg.stderr as string,
          },
        };
      }
      // Session-level progress: silent (no useful output to show mid-execution)
      return;
    }

    if (message.subtype === 'hook_response') {
      const msg = message as Record<string, unknown>;
      const hookEvent = msg.hook_event as string;
      const isToolContextual = TOOL_CONTEXTUAL_HOOK_EVENTS.has(hookEvent);

      if (isToolContextual) {
        yield {
          type: 'hook_response',
          data: {
            hookId: msg.hook_id as string,
            hookName: msg.hook_name as string,
            exitCode: msg.exit_code as number | undefined,
            outcome: msg.outcome as 'success' | 'error' | 'cancelled',
            stdout: msg.stdout as string,
            stderr: msg.stderr as string,
          },
        };
      } else if ((msg.outcome as string) === 'error') {
        // Session-level failure: escalate to persistent error
        yield {
          type: 'error',
          data: {
            message: `Hook "${msg.hook_name as string}" failed (${hookEvent})`,
            code: 'hook_failure',
            category: 'execution_error',
            details: (msg.stderr as string) || (msg.stdout as string),
          },
        };
      }
      // Session-level success: silent (already shown via system_status on start)
      return;
    }
  }

  // Catch-all: log unhandled system subtypes for debugging (moved from the dispatcher).
  logger.debug(
    'Unhandled SDK message type: %s (subtype: %s)',
    message.type,
    'subtype' in message ? (message as Record<string, unknown>).subtype : 'none'
  );
}

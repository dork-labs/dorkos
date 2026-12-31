import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { StreamEvent } from '@dorkos/shared/types';
import type { AgentSession, ToolState } from '../../agent-types.js';
import { detectAuthError } from '@dorkos/shared/runtime-error-classification';
import { describeAssistantError, SURFACED_ASSISTANT_ERRORS } from '../sdk-error-mapping.js';
import { buildApiErrorPart } from '../api-error-record.js';
import { reportSessionLimit } from '../../accounts/session-limit.js';
import { isCreditsClaudeRoot } from '../../credits-root.js';
import {
  parseCreatedTaskId,
  buildTaskIdAssignedEvent,
  buildTaskRemovedEvent,
} from '../build-task-event.js';
import { commandAnswerText } from '../../sessions/frames/frame-kinds.js';
import { recordToolResultImages } from '../../tool-result-images.js';
import { rememberToolCommand } from '../turn-work-stop.js';
import { logger } from '../../../../../lib/logger.js';
import {
  noteSecretDenyRefusal,
  rememberReadTarget,
} from '../../secret-files/secret-deny-refusal.js';

/** Extract text from a tool_result content field (file-local, loosely-typed for SDK messages). */
function extractToolResultText(content: unknown): string {
  if (!content) return '';
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return (content as Array<Record<string, unknown>>)
    .filter((b) => b.type === 'text' && b.text)
    .map((b) => b.text as string)
    .join('\n');
}

/**
 * The two tool-result serialization markers the Claude Agent SDK emits when it
 * flattens structured MCP resource content to text (verified empirically —
 * spec `mcp-apps-host` §0):
 *
 * - EmbeddedResource → `[Resource from <server> at <ui://…>] <body>`
 * - ResourceLink     → `[Resource link: <name>] <ui://…>`
 *
 * Extraction is anchored on these markers ONLY — a bare `ui://` substring
 * elsewhere in tool output (JSON payloads, docs text, prompt-injected content
 * the agent fetched) must NOT trigger the app renderer. Downstream gates
 * (scheme/membership/mime/consent) would still hold, but an unanchored match
 * would hand attacker-influenced text a consent card and a server-side
 * resources/read probe.
 */
const UI_RESOURCE_MARKERS = [
  /\[Resource from [^\]]+ at (ui:\/\/[^\s\]"'<>]+)\]/i,
  /\[Resource link:[^\]]*\]\s*(ui:\/\/[^\s\]"'<>]+)/i,
];

/**
 * Detect an MCP App (SEP-1865) `ui://` resource referenced by a tool result.
 *
 * This is the text-parse **fallback** trigger (spec `mcp-apps-host` §0/§2.2):
 * the Claude Agent SDK strips `_meta` and flattens structured resource /
 * resource_link blocks to plain text, so the only surviving signal is the
 * `ui://` URI inside one of the SDK's serialization markers
 * ({@link UI_RESOURCE_MARKERS}). There is deliberately no bare-token fallback.
 * The URI drives the server-side resource fetch; the flattened HTML is not
 * trusted as a render source (it is prefix-wrapped and carries no
 * mime/CSP/permission metadata).
 *
 * @param text - Concatenated tool-result text.
 * @returns The first marker-anchored `ui://` URI, or undefined.
 */
function extractUiResourceUri(text: string): string | undefined {
  for (const marker of UI_RESOURCE_MARKERS) {
    const match = text.match(marker);
    if (match) return match[1];
  }
  return undefined;
}

/**
 * Map `assistant`, `user`, `tool_use_summary`, and `tool_progress` SDK messages to
 * zero or more StreamEvents.
 *
 * These carry tool-call backfill, tool results, forwarded subagent text, and tool
 * progress output. Reads and writes `toolState` for tool-id/result correlation.
 *
 * @param message - The SDK message to map (assistant/user/tool_use_summary/tool_progress).
 * @param session - In-memory session state (its `lastRequestUsage` is updated from
 *   main-thread assistant messages so the runtime can report current context usage).
 * @param toolState - Mutable tool tracking state (read and written).
 * @param sessionId - DorkOS session identifier, stamped on a usage-limit
 *   `session_status`; the session's SDK id when omitted.
 */
export async function* mapMessageEvent(
  message: SDKMessage,
  session: AgentSession,
  toolState: ToolState,
  sessionId?: string
): AsyncGenerator<StreamEvent> {
  // Backfill tool input from completed assistant message (for MCP tools with empty input)
  if (message.type === 'assistant') {
    // Forwarded subagent assistant messages (SDK `forwardSubagentText`). The SDK
    // forwards a subagent's text as complete `assistant` messages tagged with
    // `parent_tool_use_id` — NOT as stream-event deltas — so this is where subagent
    // text actually arrives. Emit each text block as `subagent_text_delta`, correlated
    // to the spawning Task tool call, then return without touching main-thread tool or
    // error state. Non-text blocks (tool_use / thinking) are dropped — v1 is text only.
    const subagentParentToolUseId = (message as { parent_tool_use_id?: string | null })
      .parent_tool_use_id;
    if (subagentParentToolUseId) {
      const subagentContent = (message as { message?: { content?: unknown } }).message?.content;
      if (Array.isArray(subagentContent)) {
        for (const block of subagentContent as Array<Record<string, unknown>>) {
          if (block.type === 'text' && typeof block.text === 'string' && block.text) {
            yield {
              type: 'subagent_text_delta',
              data: { parentToolUseId: subagentParentToolUseId, text: block.text },
            };
          }
        }
      }
      return;
    }

    // Capture this main-thread request's input-side usage. Each completed
    // assistant message carries the per-request usage; the last one before the
    // result reflects the current context-window occupancy. (The result message's
    // modelUsage sums every request in the turn and would over-count.)
    const assistantBody = (message as Record<string, unknown>).message as
      Record<string, unknown> | undefined;
    const usage = assistantBody?.usage as Record<string, unknown> | undefined;
    if (usage) {
      session.lastRequestUsage = {
        inputTokens: (usage.input_tokens as number | undefined) ?? 0,
        cacheReadTokens: (usage.cache_read_input_tokens as number | undefined) ?? 0,
        cacheCreationTokens: (usage.cache_creation_input_tokens as number | undefined) ?? 0,
      };
    }
    if (typeof assistantBody?.model === 'string' && assistantBody.model !== '<synthetic>') {
      session.lastRequestModel = assistantBody.model;
    }

    // SDK 0.3.144+: assistant messages can carry a terminal `error` (e.g. the
    // selected model is unavailable). Surface the ones not already reported via
    // the retry / rate-limit / max-tokens channels as a clear error event.
    const assistantError = (message as Record<string, unknown>).error as string | undefined;
    // A hard usage limit (spec claude-account-fleet D4). It has its own branch
    // rather than a place in SURFACED_ASSISTANT_ERRORS on purpose: DorkOS has no
    // copy for it, because the CLI's own sentence ("You've hit your weekly
    // limit · resets …") says more than any generic phrasing could, and it must
    // stay UNCATEGORISED, because a category puts a Retry on a card that cannot
    // honour it until the window resets. The reload path reads the same record
    // with the same rule (`buildApiErrorPart`), so live and reload agree
    // (DOR-1649). Transient 429s ride `api_retry` and never reach here.
    if (assistantError === 'rate_limit') {
      const noticeText = apiErrorNoticeText(assistantBody) ?? '';
      const part = buildApiErrorPart('rate_limit', noticeText);
      yield {
        type: 'error',
        data: {
          message: part.message,
          code: 'rate_limit',
          ...(part.category !== undefined && { category: part.category }),
          ...(part.details !== undefined && { details: part.details }),
        },
      };
      const limitStatus = reportSessionLimit(session, sessionId ?? session.sdkSessionId);
      if (limitStatus) yield limitStatus;
    }
    if (assistantError && SURFACED_ASSISTANT_ERRORS.has(assistantError)) {
      // The CLI writes its own sentence for the failure as the message's one
      // text block ("API Error: … safeguards flagged this message … Request
      // ID: req_…"). It decides the copy for `invalid_request` and rides along
      // in `details` so the request id is never lost — the reload path
      // (`api-error-record.ts`) already kept it; the live path dropped it.
      const noticeText = apiErrorNoticeText(assistantBody);
      // Only DorkOS's own endpoint may put its words on the card (DOR-4845).
      // The account the running process really started on comes first.
      const root =
        session.sdkReportedBilling?.root ?? session.launchedAccountRoot ?? session.accountRoot;
      const described = describeAssistantError(assistantError, noticeText, {
        fromDorkosEndpoint: root !== undefined && isCreditsClaudeRoot(root),
      });
      yield {
        type: 'error',
        data: {
          message: described,
          code: assistantError,
          // Auth failures (revoked/expired sign-in) get the re-auth category so
          // the client offers a "Fix sign-in" affordance; keep the human message.
          // A server error is never one, whatever an endpoint's quoted words say.
          category:
            assistantError !== 'server_error' &&
            detectAuthError({ message: described, code: assistantError })
              ? 'auth_error'
              : 'execution_error',
          ...(noticeText !== undefined && { details: noticeText }),
        },
      };
    }

    const commandAnswer = commandAnswerText(message);
    if (commandAnswer !== undefined) yield { type: 'text_delta', data: { text: commandAnswer } };

    const content = (message as Record<string, unknown>).message;
    const contentBlocks = (content as Record<string, unknown>)?.content;
    if (Array.isArray(contentBlocks)) {
      for (const block of contentBlocks as Array<Record<string, unknown>>) {
        // A shell's command, for the task it may start (DOR-3285).
        rememberToolCommand(session, block);
        rememberReadTarget(block);
        if (
          block.type === 'tool_use' &&
          typeof block.id === 'string' &&
          !toolState.toolInputReceived.has(block.id) &&
          toolState.toolNameById.has(block.id)
        ) {
          const inputStr = JSON.stringify(block.input ?? {});
          yield {
            type: 'tool_call_delta',
            data: {
              toolCallId: block.id,
              toolName: toolState.toolNameById.get(block.id) ?? '',
              input: inputStr,
              status: 'running',
            },
          };
        }
      }
    }
    return;
  }

  // Extract tool results from user messages (MCP tools deliver results here, not via tool_use_summary)
  //
  // A compaction's own bookkeeping arrives here too — four messages, all
  // deliberately dropped:
  //
  //  1. the replacement summary (`isCompactSummary`, "This session is being
  //     continued from a previous conversation…"), which is context for the
  //     model, not something the person asked the agent to say;
  //  2. `<local-command-caveat>`, which tells the model to ignore what follows;
  //  3. `<command-name>`, the command the person just typed, already on screen;
  //  4. `<local-command-stdout>`, raw terminal output, ANSI escapes and all.
  //
  // Every one of them carries `message.content` as a bare string rather than a
  // block array, so the guard below skips them all without a special case. None
  // is the proof that a `/compact` succeeded — the `compact_boundary` system
  // event is, and the empty-stream guard counts it
  // (`@dorkos/shared/empty-stream-guard`, DOR-1235). Surfacing these four as
  // transcript content would only put CLI plumbing in front of a person.
  if (message.type === 'user') {
    // Skip replay messages during session resume
    if ((message as Record<string, unknown>).isReplay) return;
    // Skip forwarded subagent user messages (parent_tool_use_id set) — their tool
    // results belong to the subagent's own transcript, not the main thread.
    if ((message as Record<string, unknown>).parent_tool_use_id) return;

    const content = (message as Record<string, unknown>).message;
    const contentBlocks = (content as Record<string, unknown>)?.content;
    if (Array.isArray(contentBlocks)) {
      for (const block of contentBlocks as Array<Record<string, unknown>>) {
        if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
          // Whatever the result carried that was NOT text. Recorded, not
          // stored: this mapper does no I/O, so `media-capture.ts` drains the
          // intent from the turn loop and announces the picture by URL.
          //
          // This is the `Read`-a-PNG case, and it is the reason the whole
          // change exists. `extractToolResultText` below answers '' for a
          // result whose only block is an image, so the `if (resultText)`
          // guard emits nothing at all — the picture used to end here,
          // silently, on the DEFAULT runtime.
          //
          // ABOVE the summary skip, deliberately. A `tool_use_summary` replaces
          // a tool result's TEXT with a sentence; it does not replace a
          // picture, and there is nowhere else the bytes appear. Recording
          // after the skip would mean the day the SDK starts summarizing
          // image-bearing results, the image silently disappears again — the
          // exact regression this change exists to end. Announcing it twice is
          // not the risk: the identity is the tool call plus the block index,
          // and `recordToolResultImages` is single-shot on that.
          recordToolResultImages(toolState, block.tool_use_id, block.content);
          const resultText = extractToolResultText(block.content);
          // Before the skip below: a refused built-in tool can be resolved already (DOR-3510).
          noteSecretDenyRefusal(
            block.tool_use_id,
            toolState.toolNameById.get(block.tool_use_id) ?? '',
            resultText,
            block.is_error === true
          );

          // Skip tools already resolved via tool_use_summary (built-in tools)
          if (toolState.resolvedResultIds.has(block.tool_use_id)) continue;

          // TaskCreate carries no id in its input — the tool_result is the
          // only place the SDK's real id ever appears. Resolve the pending
          // task (created under a provisional key, see `build-task-event.ts`)
          // to that real id here, or drop it if the call failed (DOR-1441).
          //
          // `is_error` — not "did the text parse" — is what decides removal.
          // A successful call whose confirmation text doesn't match the
          // expected shape (a future SDK wording change, a leading blank
          // block) must never look identical to a genuine failure: that
          // would silently delete a task the SDK actually created. Keep the
          // pending row and warn instead, so the drift is visible rather
          // than a task quietly vanishing from the list.
          if (toolState.toolNameById.get(block.tool_use_id) === 'TaskCreate') {
            if (block.is_error) {
              yield { type: 'task_update', data: buildTaskRemovedEvent(block.tool_use_id) };
            } else {
              const realId = parseCreatedTaskId(resultText);
              if (realId) {
                yield {
                  type: 'task_update',
                  data: buildTaskIdAssignedEvent(block.tool_use_id, realId),
                };
              } else {
                logger.warn(
                  'TaskCreate succeeded but its confirmation text did not match the expected ' +
                    'format — keeping the task pending under %s: %s',
                  block.tool_use_id,
                  resultText
                );
              }
            }
          }

          // THE TERMINAL FRAME, and since DOR-2011 the only one. `tool_call_end`
          // fires when the model finishes typing the tool's arguments — before
          // any permission prompt, before the tool runs — so it reports
          // `running` and settles nothing. That makes this the single place a
          // claude-code tool call can be said to have ended, which changes two
          // things about it:
          //
          //  1. It is emitted for EVERY result block, not only the ones with
          //     text. A `Read` of a PNG answers with an image and no text at
          //     all, and a call this skipped would now spin forever. The
          //     `result` field is simply omitted when there is nothing to put
          //     in it, which is what the client already reads as "no output"
          //     (and leaves any streamed `tool_progress` standing).
          //  2. It reports `error` when the SDK says the call failed, instead
          //     of stamping every outcome `complete`. A DENIED tool arrives
          //     here as `is_error: true` carrying "User denied tool execution",
          //     and used to land wearing a green check that overwrote the
          //     `error` the denial had just set (the DOR-1293 class, at the one
          //     door where the person's own refusal is what failed it). The
          //     JSONL-derived history has always read `is_error` this way
          //     (`sessions/tool-result-outcome.ts`), so this is the live stream
          //     catching up to the transcript rather than a new opinion.
          const uiResourceUri = resultText ? extractUiResourceUri(resultText) : undefined;
          yield {
            type: 'tool_result',
            data: {
              toolCallId: block.tool_use_id,
              toolName: toolState.toolNameById.get(block.tool_use_id) ?? '',
              ...(resultText ? { result: resultText } : {}),
              status: block.is_error === true ? 'error' : 'complete',
              // MCP App (SEP-1865): populate `ui` when the result references a
              // ui:// resource so the client can render the app (spec §2.2).
              ...(uiResourceUri ? { ui: { resourceUri: uiResourceUri } } : {}),
            },
          };
        }
      }
    }
    return;
  }

  // Handle tool use summaries
  if (message.type === 'tool_use_summary') {
    const summary = message as { summary: string; preceding_tool_use_ids: string[] };
    for (const toolUseId of summary.preceding_tool_use_ids) {
      toolState.resolvedResultIds.add(toolUseId);
      yield {
        type: 'tool_result',
        data: {
          toolCallId: toolUseId,
          toolName: toolState.toolNameById.get(toolUseId) ?? '',
          result: summary.summary,
          status: 'complete',
        },
      };
    }
    return;
  }

  // Handle tool progress (intermediate output from long-running tools)
  if (message.type === 'tool_progress') {
    const progress = message as unknown as { tool_use_id: string; content: string };
    yield {
      type: 'tool_progress',
      data: {
        toolCallId: progress.tool_use_id,
        content: progress.content,
      },
    };
    return;
  }
}

/**
 * The CLI's own text for an API-error assistant message: the first text block,
 * trimmed, or nothing when the message carried none.
 */
function apiErrorNoticeText(body: Record<string, unknown> | undefined): string | undefined {
  const blocks = body?.content;
  if (!Array.isArray(blocks)) return undefined;
  const first = blocks[0] as Record<string, unknown> | undefined;
  const text = first?.type === 'text' && typeof first.text === 'string' ? first.text.trim() : '';
  return text === '' ? undefined : text;
}

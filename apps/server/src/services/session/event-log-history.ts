/**
 * Reconstruct completed-turn {@link HistoryMessage}s from a session's EventLog
 * stream — the history loader for LOG-BACKED runtimes (ADR-0263 "own the
 * boundary, not the bytes"): a stateless adapter has no native transcript, so
 * the DorkOS-owned event stream is its only persistence. The Claude adapter
 * never uses this (its history comes from JSONL).
 *
 * Folding rules:
 *   - `turn_start.userMessage` (the DorkOS trigger content, ADR-0264) emits a
 *     user message — including for the still-open turn, matching the Claude
 *     adapter where the user message is on disk the moment the turn starts.
 *   - Assistant output (`text_delta` accumulation, `tool_call`/`tool_result`
 *     merged by toolCallId, `tool_progress` appended) emits one assistant
 *     message per turn, only once the turn closes with `turn_end` — the open
 *     turn's events are delivered separately as `inProgressTurn`.
 *   - `subagent_update` keeps a helper card in its original position.
 *     Progress and completion can arrive even after the starting turn closes.
 *   - `question_prompt` attaches its questions to the tool call that raised it,
 *     and the `interaction_resolved` that retires it attaches how it ended, so
 *     a reopened transcript still shows what was asked and what became of it.
 *   - `compact_boundary` emits a `messageType: 'compaction'` message at its own
 *     seq — the same shape the Claude adapter builds from JSONL, so one row
 *     renders both. It is the only fold that does not require an open turn.
 *   - Message ids are deterministic from the turn's `turn_start` seq (the
 *     boundary's from its own), so a rebuilt snapshot yields stable ids across
 *     reconnects.
 *
 * Deliberate simplifications vs Claude's JSONL history: a plain turn carries no
 * `parts` array (all turn text concatenates ahead of the tool list, so
 * text/tool interleaving order is lost), `thinking_delta` is dropped, and
 * `progressOutput` is kept alongside the terminal `result`. A FAILED turn (one
 * that carried `error` events) does emit `parts` so the failure reconstructs
 * inline, matching what Claude's JSONL history provides. Sufficient for the
 * contract proof; a real log-backed runtime wanting full render fidelity would
 * extend the fold. The reconstructable depth is bounded by
 * `EVENT_LOG_MAX_EVENTS` — turns trimmed from the log fall out of history by
 * design (that IS the retention policy of a log-backed runtime).
 *
 * @module services/session/event-log-history
 */
import {
  approvalOutcomeOf,
  questionOutcomeOf,
  type SessionEvent,
} from '@dorkos/shared/session-stream';
import { timingPayload } from './turn-stream/timing-events.js';
import type {
  BackgroundTaskPart,
  ErrorPart,
  HistoryMessage,
  HistoryToolCall,
  ImagePart,
  MessagePart,
} from '@dorkos/shared/types';
import { SDK_TOOL_NAMES } from '@dorkos/shared/constants';
import {
  describeCodexDiagnostic,
  describeKnownModelError,
} from '@dorkos/shared/runtime-error-classification';

/** The `error` session-event member, the per-turn error accumulator entry. */
type ErrorSessionEvent = Extract<SessionEvent, { type: 'error' }>;

/** The resolved-interaction fields a tool call carries into history. */
type ApprovalReceipt = Pick<
  HistoryToolCall,
  | 'approvalOutcome'
  | 'approvalResolvedAt'
  | 'approvalStartedAt'
  | 'approvalReasonGiven'
  | 'questionOutcome'
>;

type Positioned<T> = { at: number; item: T };

/** Accumulator for one turn while folding the event stream. */
interface TurnAccumulator {
  /** The turn's `turn_start` seq — the deterministic id base. */
  seq: number;
  /** Concatenated assistant text deltas. */
  text: string;
  /** Tool calls merged by toolCallId, in first-seen order. */
  tools: Map<string, HistoryToolCall>;
  /** Text offsets at first appearance. Updates keep the same item and position. */
  positions: Positioned<HistoryToolCall | BackgroundTaskPart | ImagePart>[];
  /** One card per helper id in this reply, even if it starts again. */
  helpers: Map<string, Positioned<BackgroundTaskPart>>;
  /** Typed turn errors, in arrival order. */
  errors: ErrorSessionEvent[];
  /**
   * Images the turn produced, in arrival order.
   *
   * For a log-backed runtime this stream IS the transcript, so an
   * `image_attachment` that is not rebuilt here is a picture that exists on
   * disk and is reachable from nothing. OpenCode declares `logBackedHistory`
   * precisely so this loader is the fallback when its sidecar read fails — and
   * a picture vanishing on that path, with no error, is the same silent drop
   * the whole feature exists to end.
   */
  images: ImagePart[];
  /**
   * Answered approvals, by the id of the tool call each one gated. Applied when
   * the turn closes rather than on arrival, so a runtime that reports the
   * answer before the call it gated still annotates the right tool.
   */
  receipts: Map<string, ApprovalReceipt>;
}

/** Resolutions after which the gated tool never ran: nobody allowed it. */
const UNRUN_RESOLUTIONS = new Set<string | undefined>(['cancelled', 'expired', 'denied']);

/** Get-or-create the merged tool entry for a toolCallId. */
function toolEntry(turn: TurnAccumulator, toolCallId: string, toolName: string): HistoryToolCall {
  let entry = turn.tools.get(toolCallId);
  if (!entry) {
    entry = { toolCallId, toolName, status: 'complete' };
    turn.tools.set(toolCallId, entry);
    turn.positions.push({ at: turn.text.length, item: entry });
  }
  return entry;
}

/**
 * Apply the turn's answered approvals onto the tool calls they gated.
 *
 * A receipt whose tool call is not in this turn is dropped: history annotates
 * what it holds and invents nothing. (That is the ordinary shape for a runtime
 * whose permission ids live in their own id space — OpenCode answers a
 * `Permission.id`, which is not any tool call's id.)
 */
function applyReceipts(turn: TurnAccumulator): void {
  for (const [toolCallId, receipt] of turn.receipts) {
    const tool = turn.tools.get(toolCallId);
    if (tool) Object.assign(tool, receipt);
  }
}

/**
 * Say so when a question in this turn never resolved.
 *
 * A turn really can end with a question still open. The cases are narrower than
 * "something crashed", and worth naming precisely:
 *
 * - The turn was INTERRUPTED, or ended for its own reasons, while the ask was
 *   still pending — the projector models exactly this (it holds interactions
 *   across `turn_end` and settles `blocked` separately).
 * - The log was TRIMMED between the ask and its answer (`EVENT_LOG_MAX_EVENTS`).
 * - The resolution arrived LATE, after `turn_end` — handled, but by
 *   {@link applyLateReceipts} rather than here.
 *
 * A runtime dying is NOT one of them: `feedProjector` closes the turn in its
 * `finally`, so a dead runtime still emits `turn_end` and its questions are
 * marked here like any other. A SERVER crash emits no `turn_end` at all, and
 * then this turn produces no assistant message to mark.
 *
 * Left unmarked, such a question reaches the renderer as "settled, with no
 * answers" — the exact shape an ANSWERED question takes on a client that did
 * not submit it — and drew a green "Question answered" over it (DOR-1293).
 *
 * Marked by TOOL NAME as well as by a parsed `questions` array, so the row
 * survives the fail-closed `question_prompt` fold: an ask whose id did not
 * match any tool call loses its options, but the call that raised it still
 * says it went unanswered instead of showing a bare tool card.
 */
function markUnresolvedQuestions(turn: TurnAccumulator): void {
  for (const tool of turn.tools.values()) {
    const isQuestion =
      tool.questions !== undefined || tool.toolName === SDK_TOOL_NAMES.ASK_USER_QUESTION;
    if (isQuestion && tool.questionOutcome === undefined) {
      tool.questionOutcome = 'unresolved';
    }
  }
}

/**
 * What one resolved interaction leaves on the tool call it belongs to, or
 * `undefined` when it earns no record at all (a withdrawn approval, a
 * resolution whose kind the runtime never said).
 *
 * `approvalOutcomeOf` and `questionOutcomeOf` are the shared definitions — the
 * same two the client's live fold and the claude-code overlay read — so a
 * reopened transcript says what the person saw.
 *
 * @param event - The resolving `interaction_resolved` event.
 */
function receiptFor(
  event: Extract<SessionEvent, { type: 'interaction_resolved' }>
): ApprovalReceipt | undefined {
  const questionOutcome = questionOutcomeOf(event);
  if (questionOutcome !== undefined) return { questionOutcome };
  const approvalOutcome = approvalOutcomeOf(event);
  if (approvalOutcome === undefined) return undefined;
  return {
    approvalOutcome,
    approvalResolvedAt: event.at,
    approvalStartedAt: event.startedAt,
    approvalReasonGiven: event.reasonGiven,
  };
}

/**
 * Apply resolutions that arrived AFTER their turn closed.
 *
 * `interaction_resolved` is not bounded by the turn that raised the ask — the
 * projector deliberately holds interactions across `turn_end`, settling
 * `blocked` on its own schedule — so a question answered a beat late used to
 * hit `if (!turn) break` and be dropped. Before DOR-1293 that read as
 * "Question answered" and was right by accident; after it, the turn-end stamp
 * had already written `unresolved`, so a question somebody DID answer claimed
 * nobody had. Neither is acceptable, and the fix is the same: keep the late
 * resolution and let it land.
 *
 * Runs once at the end of the fold, over the emitted messages, so it reaches
 * BOTH shapes — the `toolCalls` a clean turn carries and the `parts` a failed
 * one rebuilds (which are fresh objects, not the accumulator's).
 *
 * @param messages - Every message the fold produced.
 * @param late - Receipts whose turn had already closed, by tool-call id.
 */
function applyLateReceipts(messages: HistoryMessage[], late: Map<string, ApprovalReceipt>): void {
  if (late.size === 0) return;
  for (const message of messages) {
    for (const tool of message.toolCalls ?? []) {
      const receipt = late.get(tool.toolCallId);
      if (receipt) Object.assign(tool, receipt);
    }
    for (const part of message.parts ?? []) {
      if (part.type !== 'tool_call') continue;
      const receipt = late.get(part.toolCallId);
      if (receipt) Object.assign(part, receipt);
    }
  }
}

/**
 * Map an accumulated `error` event to an {@link ErrorPart}. Keep the existing
 * `[code]` diagnostic prefix. Only the Git-folder refusal also carries its
 * structured code so completed history retains its actionable heading without
 * changing other historical error-card behavior.
 */
function toErrorPart(error: ErrorSessionEvent): ErrorPart {
  const modelError = describeKnownModelError(error.message);
  const rawDetails = modelError?.details
    ? error.details?.includes(modelError.details)
      ? error.details
      : [error.details, modelError.details].filter(Boolean).join('\n')
    : error.details;
  const details =
    error.code !== undefined
      ? rawDetails !== undefined
        ? `[${error.code}] ${rawDetails}`
        : `[${error.code}]`
      : rawDetails;
  return {
    type: 'error',
    message: modelError?.message ?? error.message,
    ...(error.code === 'codex_git_metadata_unavailable' ? { code: error.code } : {}),
    ...(modelError?.category !== undefined
      ? { category: modelError.category }
      : error.category !== undefined
        ? { category: error.category }
        : {}),
    ...(details !== undefined ? { details } : {}),
  };
}

/**
 * Only starts name a task's kind or start time. Progress also says 'running',
 * so it can update a live helper but must never create or reopen a card.
 */
function foldHelper(
  turn: TurnAccumulator | null,
  running: Map<string, BackgroundTaskPart>,
  event: Extract<SessionEvent, { type: 'subagent_update' }>
): void {
  const { taskId, taskType, startedAt, status } = event;
  // In older starts, a command is still evidence of a shell without a kind.
  const kind = taskType ?? (event.command !== undefined ? 'bash' : undefined);
  if (kind !== undefined && kind !== 'agent') {
    running.delete(taskId);
    return;
  }
  let part = running.get(taskId);
  if (!part) {
    const start = status === 'running' && (taskType === 'agent' || startedAt !== undefined);
    if (!turn || !start) return;
    part = {
      type: 'background_task',
      taskId,
      taskType: 'agent',
      startedAt: startedAt ?? 0,
      status,
    };
    // A new lifetime within one reply uses the original position and key,
    // without inheriting the previous run's progress or summary.
    const position = turn.helpers.get(taskId);
    if (position) position.item = part;
    else {
      const first = { at: turn.text.length, item: part };
      turn.helpers.set(taskId, first);
      turn.positions.push(first);
    }
    running.set(taskId, part);
  }
  part.status = status;
  if (status !== 'running') running.delete(taskId);
  if (event.description !== undefined) part.description = event.description;
  if (event.ambient !== undefined) part.ambient = event.ambient;
  if (event.toolUses !== undefined) part.toolUses = event.toolUses;
  if (event.lastToolName !== undefined) part.lastToolName = event.lastToolName;
  if (event.summary !== undefined) part.summary = event.summary;
}

/** Project the fully merged call, including receipts applied at turn end. */
function toToolPart(tool: HistoryToolCall): MessagePart {
  return {
    type: 'tool_call',
    ...timingPayload(tool),
    toolCallId: tool.toolCallId,
    toolName: tool.toolName,
    status: tool.status,
    ...(tool.input !== undefined ? { input: tool.input } : {}),
    ...(tool.result !== undefined ? { result: tool.result } : {}),
    ...(tool.progressOutput !== undefined ? { progressOutput: tool.progressOutput } : {}),
    // Same reason as the approval receipt below: a part list is what the
    // client renders from when present, so a question that lived only on
    // `toolCalls` would lose both its options and its ending on a failed turn.
    ...(tool.questions !== undefined
      ? {
          interactiveType: 'question' as const,
          questions: tool.questions,
          answers: tool.answers,
          questionOutcome: tool.questionOutcome,
        }
      : {}),
    // A part list is what the client renders from when present, so a receipt
    // that lived only on `toolCalls` would vanish on a failed turn.
    // `interactiveType` is what marks the part as a permission prompt at all.
    ...(tool.approvalOutcome !== undefined
      ? {
          interactiveType: 'approval' as const,
          approvalOutcome: tool.approvalOutcome,
          approvalResolvedAt: tool.approvalResolvedAt,
          approvalStartedAt: tool.approvalStartedAt,
          approvalReasonGiven: tool.approvalReasonGiven,
        }
      : {}),
  };
}

/**
 * The client renders parts exclusively when present. Include the entire reply,
 * keeping a helper where it appeared among text, tools and images. Turns with
 * no helpers retain their historical text, tools, images, errors ordering.
 */
function buildTurnParts(turn: TurnAccumulator): MessagePart[] {
  const parts: MessagePart[] = [];
  if (turn.helpers.size) {
    let from = 0;
    for (const { item, at } of turn.positions) {
      if (at > from) parts.push({ type: 'text', text: turn.text.slice(from, at) });
      parts.push('type' in item ? item : toToolPart(item));
      from = at;
    }
    if (from < turn.text.length) parts.push({ type: 'text', text: turn.text.slice(from) });
  } else {
    if (turn.text.length > 0) parts.push({ type: 'text', text: turn.text });
    for (const tool of turn.tools.values()) parts.push(toToolPart(tool));
    for (const image of turn.images) parts.push(image);
  }
  for (const error of turn.errors) parts.push(toErrorPart(error));
  return parts;
}

/**
 * Fold a session's ordered {@link SessionEvent}s into completed-turn
 * {@link HistoryMessage}s. Pure and synchronous; tolerant of a trimmed log
 * (events before the first retained `turn_start` are unattributable and
 * skipped).
 *
 * **Times (DOR-3074).** A message carries a `timestamp` only where one was
 * recorded, never an invented one: a user message the time its turn opened
 * (`turn_start.at`, else when its turn was saved for a turn recorded before
 * that field), a reply and a turn's notices when the turn was saved, which is
 * when it finished. A steer carries none: it landed somewhere inside its turn,
 * and no record says where.
 *
 * @param events - The session's retained events in seq order (e.g.
 *   `projector.replayFrom(0)`).
 * @param savedAt - When an event's row was written (ISO 8601), or undefined
 *   when the caller has no such record (an in-memory log).
 */
export function reconstructHistoryFromEvents(
  events: SessionEvent[],
  savedAt: (event: SessionEvent) => string | undefined = () => undefined
): HistoryMessage[] {
  /** `{ timestamp }` from the record, or nothing at all. */
  const stamp = (at: string | undefined) => (at === undefined ? {} : { timestamp: at });
  const messages: HistoryMessage[] = [];
  let turn: TurnAccumulator | null = null;
  // Resolutions that landed after their own turn closed — see
  // {@link applyLateReceipts}. Last writer wins, which is what an id reused
  // across turns needs: only the most recent row could still be open.
  const lateReceipts = new Map<string, ApprovalReceipt>();
  // A warm helper may finish in a later turn. Keep its original card by
  // reference until the terminal update, even after emitting its message.
  const runningHelpers = new Map<string, BackgroundTaskPart>();

  for (const event of events) {
    switch (event.type) {
      case 'turn_start':
        turn = {
          seq: event.seq,
          text: '',
          tools: new Map(),
          helpers: new Map(),
          positions: [],
          errors: [],
          images: [],
          receipts: new Map(),
        };
        if (event.userMessage !== undefined) {
          messages.push({
            id: `user-${event.seq}`,
            role: 'user',
            content: event.userMessage,
            ...stamp(event.at !== undefined ? new Date(event.at).toISOString() : savedAt(event)),
            // The room post a room turn answered, so a reload shows its author (DOR-2113).
            ...(event.roomMessage ? { roomMessage: event.roomMessage } : {}),
          });
        }
        break;
      case 'turn_input':
        // A steer (`turn_input`) joined this turn — the person spoke again mid-
        // turn (spec `persistent-session-runtime` §P4). For a log-backed runtime
        // this stream IS the transcript, so the steer survives only if it is
        // rebuilt here; a file-backed runtime (claude-code) never uses this
        // loader, and its own transcript already records the steered input. It
        // emits a user message at the point it arrived — inline between the
        // trigger and the assistant reply, the closest this fold expresses to
        // its true position (the fold already concatenates a turn's text, so
        // exact interleaving with the assistant output is not represented).
        messages.push({ id: `steer-${event.messageId}`, role: 'user', content: event.content });
        break;
      case 'subagent_update':
        foldHelper(turn, runningHelpers, event);
        break;
      case 'text_delta':
        if (turn) turn.text += event.text;
        break;
      case 'tool_call': {
        if (!turn) break;
        const entry = Object.assign(
          toolEntry(turn, event.toolCallId, event.toolName),
          timingPayload(event)
        );
        if (event.input !== undefined) entry.input = event.input;
        break;
      }
      case 'tool_result': {
        if (!turn) break;
        const entry = Object.assign(
          toolEntry(turn, event.toolCallId, event.toolName),
          timingPayload(event)
        );
        if (event.input !== undefined) entry.input = event.input;
        if (event.result !== undefined) entry.result = event.result;
        // The terminal status the runtime reported, rather than the optimistic
        // `complete` the entry was created with. A denied or failed tool that
        // came back from history wearing a check is half of DOR-1293.
        entry.status = event.status;
        break;
      }
      case 'question_prompt': {
        // The QUESTION itself, kept. Without it a reopened transcript holds a
        // bare `AskUserQuestion` tool call — the thing a person was asked
        // vanishes, and with it any place to say how it ended (DOR-1293).
        //
        // FAILS CLOSED, exactly as `applyReceipts` does, and for the same
        // reason: this annotates a tool call the turn already holds and never
        // mints one. A runtime whose interaction ids live in their own id space
        // (the shape OpenCode's `Permission.id` already takes) would otherwise
        // produce a SECOND `AskUserQuestion` row beside the real tool call —
        // one with the questions and no result, one with the result and no
        // questions — and an id-less `question_prompt`, which the normalizer's
        // `?? ''` makes representable, would mint a row keyed on the empty
        // string.
        //
        // What survives a miss is worth being exact about. When a `tool_call`
        // raised the ask under a DIFFERENT id, that row is still in the turn and
        // `markUnresolvedQuestions` marks it by tool NAME — so the reader sees
        // an `AskUserQuestion` that went unanswered, having lost only the
        // options. When there was no tool call at all, nothing is shown, which
        // is the honest end of a trail that leads nowhere. Neither case invents
        // a row.
        if (!turn) break;
        const asked = turn.tools.get(event.id);
        if (asked) asked.questions = event.questions;
        break;
      }
      case 'tool_progress': {
        if (!turn) break;
        const entry = turn.tools.get(event.toolCallId);
        if (entry) entry.progressOutput = (entry.progressOutput ?? '') + event.content;
        break;
      }
      case 'compact_boundary': {
        // Pushed HERE, at its own seq, rather than at `turn_end`: its whole job
        // is to mark a position in the transcript.
        //
        // The shape mirrors what the Claude adapter builds from JSONL
        // (transcript-parser.ts: `messageType: 'compaction'` + `compactMetadata`)
        // so one row renders both. Content is empty because this stream carries
        // no summary text — Claude's summary lives in the record the boundary
        // annotates, and a log-backed runtime has no equivalent. Fields are
        // copied one at a time on `!== undefined`, not truthiness, so a
        // measured zero survives.
        //
        // NOT guarded on an open turn, unlike every fold above it — but be
        // precise about what that buys, because the durable store makes the
        // unguarded case narrower than it looks. `SessionEventStore.appendTurn`
        // flushes only turn events, so a boundary INSIDE a turn (every path
        // that exists today: `/compact` wraps one, and OpenCode's mid-turn
        // boundary rides the turn it fires in) is persisted and survives a
        // restart, while a boundary arriving OUTSIDE any turn is given a seq
        // and never written. So the unguarded arm serves exactly one topology:
        // the no-store fallback in `readLogBackedHistory` — the live
        // projector's in-memory log, i.e. unit tests with no
        // Db. It stays unguarded because dropping it there too would trade a
        // reader's only explanation for the history above it against nothing,
        // not because a durable out-of-turn boundary is a case we serve.
        //
        // ORDERING, unresolved on purpose. A boundary lands at its own seq but
        // this turn's assistant message is only pushed at `turn_end`, so a
        // MID-TURN compaction reconstructs as user → compaction → assistant:
        // the rule is drawn ABOVE text that was written before it. Live, the
        // client folds the boundary into the turn's parts at the position it
        // arrived, so the same compaction reads correctly until the first
        // reload and differently afterwards. This is the general limitation
        // this module's header already names — intra-turn interleaving is not
        // reconstructible without per-part seqs — surfacing on the one event
        // where the position IS the meaning. It bites OpenCode alone (the only
        // runtime that emits a mid-turn boundary), and only on its EventLog
        // fallback, since its history normally comes from the sidecar. Fixing
        // it means giving the assistant message ordered parts rather than
        // special-casing compaction; `reconstructHistoryFromEvents — mixed
        // turn` pins today's shape so that change is a decision and not a
        // surprise.
        const meta = {
          ...timingPayload(event),
          ...(event.trigger !== undefined ? { trigger: event.trigger } : {}),
          ...(event.preTokens !== undefined ? { preTokens: event.preTokens } : {}),
          ...(event.postTokens !== undefined ? { postTokens: event.postTokens } : {}),
          ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
          ...(event.requestedBy !== undefined ? { requestedBy: event.requestedBy } : {}),
          ...(event.contextPercent !== undefined ? { contextPercent: event.contextPercent } : {}),
        };
        messages.push({
          id: `compaction-${event.seq}`,
          role: 'user',
          content: '',
          ...stamp(savedAt(event)),
          messageType: 'compaction',
          ...(Object.keys(meta).length > 0 ? { compactMetadata: meta } : {}),
        });
        break;
      }
      case 'error':
        // Compatibility for sessions recorded before Codex 0.147 diagnostics
        // were separated from failures. `item_error` is Codex's item channel;
        // only the three exact known warning shapes are omitted. Unknown and
        // terminal errors continue to reconstruct normally.
        if (
          turn &&
          !(event.code === 'item_error' && describeCodexDiagnostic(event.message) !== null)
        ) {
          turn.errors.push(event);
        }
        break;
      case 'model_substituted':
        // A turn that ran on another model than its session names, because
        // its account or credits cannot use it. For a log-backed runtime
        // this stream IS the transcript, so the notice survives a reopen only
        // if it is rebuilt here: the same lasting row the Claude Code overlay
        // puts back, in the turn it opened (after the person's message, before
        // the reply, which this fold emits at `turn_end`).
        messages.push({
          id: `model-substituted-${event.seq}`,
          role: 'assistant',
          content: '',
          ...stamp(savedAt(event)),
          parts: [
            {
              type: 'model_substituted',
              from: event.from,
              fromName: event.fromName,
              to: event.to,
              toName: event.toName,
              reason: event.reason,
            },
          ],
        });
        break;
      case 'opencode_helpers_off':
      case 'project_addons_off':
        // Keep OpenCode's lasting notices in place when the chat is reopened.
        messages.push({
          id: `${event.type.replaceAll('_', '-')}-${event.seq}`,
          role: 'assistant',
          content: '',
          ...stamp(savedAt(event)),
          parts: [
            event.type === 'opencode_helpers_off'
              ? { type: event.type }
              : {
                  type: event.type,
                  plugins: event.plugins,
                  tools: event.tools,
                  mcpServers: event.mcpServers,
                },
          ],
        });
        break;
      case 'image_attachment':
        // A reference, exactly as it rode the stream — the bytes are behind the
        // URL and this loader never touches them.
        if (turn) {
          const image: ImagePart = {
            type: 'image',
            attachmentId: event.attachmentId,
            url: event.url,
            mediaType: event.mediaType,
            size: event.size,
            ...(event.alt !== undefined ? { alt: event.alt } : {}),
          };
          turn.images.push(image);
          turn.positions.push({ at: turn.text.length, item: image });
        }
        break;
      case 'interaction_resolved': {
        // The permission prompt is a DorkOS event, so its answer has no other
        // home: for a log-backed runtime this stream IS the transcript, and
        // dropping the answer here is what made a receipt die at the next cold
        // open. `approvalOutcomeOf` is the one place the two rules live (an
        // approval, actually answered) — shared with the client's live fold so
        // the reopened line matches the one the person saw.
        //
        // A question's ending rides the same fold (DOR-1293): for a log-backed
        // runtime this stream is the ONLY transcript, so an expired or
        // dismissed question that was not recorded here came back from a reload
        // looking answered.
        //
        // A resolution arriving after its own `turn_end` is NOT dropped. The
        // projector holds interactions across the turn boundary by design, so
        // "late" is a state it models rather than an anomaly — it goes to
        // {@link applyLateReceipts}, which lands it on the already-emitted row.
        // A withdrawn or expired ask leaves its gated tool unrun, whatever the
        // last frame said; the live fold settles it the same way, so a
        // reopened transcript does not spin on a stopped turn (DOR-3202).
        const gated = turn?.tools.get(event.id);
        if (gated?.status === 'running' && UNRUN_RESOLUTIONS.has(event.resolution)) {
          gated.status = 'error';
        }
        const receipt = receiptFor(event);
        if (receipt === undefined) break;
        if (turn) turn.receipts.set(event.id, receipt);
        else lateReceipts.set(event.id, receipt);
        break;
      }
      case 'turn_end': {
        if (!turn) break;
        applyReceipts(turn);
        markUnresolvedQuestions(turn);
        // A picture, a background card or an error can be the entire reply.
        const needsParts =
          turn.errors.length > 0 || turn.images.length > 0 || turn.helpers.size > 0;
        if (turn.text.length > 0 || turn.tools.size > 0 || needsParts) {
          messages.push({
            id: `assistant-${turn.seq}`,
            role: 'assistant',
            content: turn.text,
            ...stamp(savedAt(event)),
            ...(turn.tools.size > 0 ? { toolCalls: [...turn.tools.values()] } : {}),
            ...(needsParts ? { parts: buildTurnParts(turn) } : {}),
          });
        }
        turn = null;
        break;
      }
      default:
        break;
    }
  }

  applyLateReceipts(messages, lateReceipts);
  return messages;
}

import { useCallback, useMemo, Fragment } from 'react';
import type { ChatMessage } from '../../model/use-chat-session';
import { useAppStore } from '@/layers/shared/model';
import { groupApprovalReceipts } from '../../lib/group-approval-receipts';
import { isWorkPart } from '../../lib/work-parts';
import { isSettledQuestion, questionEnding } from '../../lib/question-state';
import { StreamingText } from './StreamingText';
import {
  ApprovalPrompt,
  AskReceiptRow,
  QuestionPrompt,
  ElicitationPrompt,
  type ApprovalPromptHandle,
  type QuestionPromptHandle,
} from '@/layers/features/ask';
import { useMessageContext } from './MessageContext';
import { SubagentBlock } from './SubagentBlock';
import {
  OPENCODE_PROJECT_PLUGINS_ERROR_CODE,
  UNREADABLE_ENTRY_ERROR_CODE,
} from '@dorkos/shared/run-outcome';
import { ErrorMessageBlock } from './ErrorMessageBlock';
import { UnreadableEntryNote } from './UnreadableEntryNote';
import { ProjectPluginsNote } from './ProjectPluginsNote';
import { MemoryRecallBlock } from './MemoryRecallBlock';
import { PermissionDeniedChip } from './rows/PermissionDeniedChip';
import { CapabilityApprovalTimedOut } from './CapabilityApprovalTimedOut';
import { McpSigninCard } from './McpSigninCard';
import { CompactBoundaryRow } from './rows/CompactBoundaryRow';
import { ModelSubstitutedRow } from './rows/ModelSubstitutedRow';
import { OpenCodeHelpersOffRow } from './rows/OpenCodeHelpersOffRow';
import { ProjectAddonsOffRow } from './rows/ProjectAddonsOffRow';
import { WorkLeftRunningRow } from './rows/WorkLeftRunningRow';
import { MessageImage } from './MessageImage';
import { CompactPendingRow } from '../primitives';
import { AutoHideThinking, ToolCallWithApp } from './auto-hiding-parts';
import { CollapsibleRun } from './CollapsibleRun';
import { TouchChipStrip } from '../chips';
import { approvalHeading } from '@dorkos/shared/approval-schemas';
import { ApprovalCard } from '@/layers/features/approvals';
import { ChatAgentRequest, isConnectionRequestTool } from '@/layers/features/connections';
import { isMessagingToolName } from '@dorkos/shared/chat-messages';
import { SentChatCard } from '../messaging/SentChatCard';
import { useChatActivity } from '../../model/messaging/use-chat-activity';

/**
 * Whether a part folds into a run of finished work. Questions, approvals and an
 * agent's request for an app never do: each asks the reader for something. A
 * message to another chat never does either: it is conversation, not tool use
 * (spec `spin-off-chats` §6).
 */
function isCollapsiblePart(part: NonNullable<ChatMessage['parts']>[number]): boolean {
  if (part.type === 'thinking') return true;
  return (
    part.type === 'tool_call' &&
    !part.interactiveType &&
    !isConnectionRequestTool(part.toolName) &&
    !isMessagingToolName(part.toolName)
  );
}

/**
 * Which of a reply's parts to draw (DOR-3075).
 *
 * - `all` — everything, the way a session draws it.
 * - `reply` — what the agent said and asked, for a chat drawn as a DM. Its
 *   work (thinking, tool calls, todos, subagents) is left to the line under
 *   the reply and to the Work tab.
 * - `work` — the work alone, every step shown and none hidden, for the Work tab.
 */
export type AssistantContentShow = 'all' | 'reply' | 'work';

/**
 * Renders assistant message content by mapping over message parts.
 * Handles text parts (via StreamingText), tool call parts (via AutoHideToolCall),
 * approval parts (via ApprovalPrompt), and question parts (via QuestionPrompt).
 * Reads session/interaction state from MessageContext instead of props.
 */
export function AssistantMessageContent({
  message,
  show = 'all',
}: {
  message: ChatMessage;
  /** Which of the parts to draw. See {@link AssistantContentShow}. */
  show?: AssistantContentShow;
}) {
  const {
    sessionId,
    isStreaming,
    isLatestWidgetMessage,
    isFinalMessage,
    activeToolCallId,
    onToolRef,
    focusedOptionIndex,
    onToolDecided,
    onRetry,
    onSigninComplete,
    onChooseModel,
    inputZoneToolCallId,
    textEffect,
    runtimeLabel,
    allowsDenyReason,
  } = useMessageContext();
  // Two fields, not the whole store: any app-store write used to redraw every
  // assistant row, memoized or not (DOR-2895).
  const expandToolCalls = useAppStore((s) => s.expandToolCalls);
  // The Work tab exists to show every step, so nothing there hides itself.
  const autoHideToolCalls = useAppStore((s) => s.autoHideToolCalls) && show !== 'work';
  // A part left out is not drawn at all, so the runs below never see it.
  const messageParts = message.parts;
  const parts = useMemo(() => {
    const all = messageParts ?? [];
    return show === 'all' ? all : all.filter((part) => isWorkPart(part) === (show === 'work'));
  }, [messageParts, show]);
  // What this chat sent other chats — the Sent cards' live state. One shared
  // read per chat however many messages ask for it.
  const { sent } = useChatActivity(sessionId);

  const approvalRefCallback = useCallback(
    (handle: ApprovalPromptHandle | null) => {
      onToolRef?.(handle);
    },
    [onToolRef]
  );

  const questionRefCallback = useCallback(
    (handle: QuestionPromptHandle | null) => {
      onToolRef?.(handle);
    },
    [onToolRef]
  );

  // Which receipt speaks for each answered approval — computed once per render
  // so a batch answer collapses to a single line instead of one line per ask.
  // A messaging call is conversation even once an approval let it run: it
  // draws as its Sent card, never inside an approval receipt (spec
  // `spin-off-chats` §6), so it takes no part in the receipts.
  const receiptGroups = groupApprovalReceipts(
    parts.map((part) =>
      part.type === 'tool_call' && isMessagingToolName(part.toolName)
        ? { ...part, interactiveType: undefined }
        : part
    )
  );

  // Find the last text part for streaming cursor placement
  let lastTextPartIndex = -1;
  for (let i = parts.length - 1; i >= 0; i--) {
    if (parts[i].type === 'text') {
      lastTextPartIndex = i;
      break;
    }
  }

  /** Render a single part by index. */
  function renderPart(part: (typeof parts)[number], i: number): React.ReactNode {
    if (part.type === 'text') {
      return (
        <div key={`text-${i}`} className="msg-prose">
          <StreamingText
            content={part.text}
            isStreaming={isStreaming && i === lastTextPartIndex}
            textEffect={textEffect}
            sessionId={sessionId}
            isLatestWidgetMessage={isLatestWidgetMessage}
          />
        </div>
      );
    }
    if (part.type === 'background_task') {
      return <SubagentBlock key={part.taskId} part={part} />;
    }
    if (part.type === 'error' && part.code === OPENCODE_PROJECT_PLUGINS_ERROR_CODE) {
      return <ProjectPluginsNote key={`project-plugins-${i}`} />;
    }
    if (part.type === 'error' && part.code === UNREADABLE_ENTRY_ERROR_CODE) {
      return <UnreadableEntryNote key={`unreadable-${i}`} message={part.message} />;
    }
    if (part.type === 'error') {
      return (
        <ErrorMessageBlock
          key={`error-${i}`}
          message={part.message}
          category={part.category}
          details={part.details}
          // A `rate_limit` part becomes the out-of-usage marker, found by the
          // message's time (spec `claude-account-ui` §6.7).
          code={part.code}
          reason={part.reason}
          at={message.timestamp}
          // Retry inside the transcript re-sends the session's LAST user
          // message, so a card only earns the button by passing BOTH tests
          // below. Neither is the other in disguise, and each was found the
          // hard way.
          //
          // LAST (DOR-1677). The prompt Retry would send is the newest one, not
          // the one this card is about — those are the same message only while
          // nothing has come after it. A failure six turns back offering
          // "Retry" re-sends whatever was typed since, without warning, and
          // that includes the case where the person already moved on. Anything
          // following the card takes the offer away: the next prompt, a steer
          // that split the turn, even a quiet staged note, because every one of
          // them changes what "the last user message" means.
          //
          // CLASSIFIABLE (DOR-1649). An UNCATEGORISED part is one nothing could
          // classify — the CLI's own limit and connection notices arrive that
          // way — so there is no `retryable` answer to trust and no way to tell
          // whether re-sending would help or just spend the same limit again.
          //
          // Withholding the button is honest either way: the card still says
          // what went wrong, and the composer is right there. Categorised parts
          // on the final message keep their category's own `retryable` answer.
          // Two other Retry buttons are deliberately NOT gated here, because
          // both are panel-scoped and structurally about the turn that just
          // failed: `TurnFailedNotice` and the transport-error card `ChatPanel`
          // renders under the composer.
          onRetry={isFinalMessage && part.category !== undefined ? onRetry : undefined}
          // Ungated here, unlike `onRetry` directly above — and not because the
          // automatic send is the laxer offer. It is the stricter one; both of
          // those tests are simply answered somewhere better (DOR-1650).
          //
          // CLASSIFIABLE: this only fires when someone pressed Sign in on THIS
          // card, and an uncategorised part never draws one — the sign-in is an
          // `auth_error` affordance.
          //
          // LAST: `resolveSigninResumeText` reads the conversation's TAIL
          // rather than this card's position, so a mid-history sign-in declines
          // on evidence — nothing since the failure — instead of on where the
          // row happens to sit. That is the stronger test, and it has to be:
          // Retry gates a button a person chooses to press, while this sends
          // with nobody's hand on it. The card itself is deliberately NOT
          // position-gated (see the sibling test in `ErrorMessageBlock`): a
          // broken login is broken now, whenever it broke.
          onSigninComplete={onSigninComplete}
          onChooseModel={onChooseModel}
          runtimeLabel={runtimeLabel}
          sessionId={sessionId}
        />
      );
    }
    if (part.type === 'thinking') {
      return (
        <AutoHideThinking
          key={`thinking-${i}`}
          part={part}
          autoHide={autoHideToolCalls}
          index={i}
        />
      );
    }
    if (part.type === 'elicitation') {
      return (
        <ElicitationPrompt
          key={`elicitation-${part.interactionId}`}
          sessionId={sessionId}
          interactionId={part.interactionId}
          serverName={part.serverName}
          message={part.message}
          mode={part.mode}
          url={part.url}
          requestedSchema={part.requestedSchema}
          status={part.status}
          action={part.action}
        />
      );
    }
    if (part.type === 'memory_recall') {
      return (
        <MemoryRecallBlock
          key={`memory-recall-${i}`}
          mode={part.mode}
          memories={part.memories}
          isStreaming={part.isStreaming ?? false}
        />
      );
    }
    if (part.type === 'permission_denied') {
      return (
        <PermissionDeniedChip
          key={`permission-denied-${part.toolCallId}-${i}`}
          toolName={part.toolName}
          reasonType={part.reasonType}
          reason={part.reason}
          message={part.message}
          agentId={part.agentId}
        />
      );
    }
    if (part.type === 'model_substituted') {
      return <ModelSubstitutedRow key={`model-substituted-${i}`} {...part} />;
    }
    if (part.type === 'opencode_helpers_off') {
      return <OpenCodeHelpersOffRow key={`opencode-helpers-off-${i}`} />;
    }
    if (part.type === 'project_addons_off') {
      return (
        <ProjectAddonsOffRow
          key={`project-addons-off-${i}`}
          plugins={part.plugins}
          tools={part.tools}
          mcpServers={part.mcpServers}
        />
      );
    }
    if (part.type === 'work_left_running') {
      return <WorkLeftRunningRow key={`work-left-${i}`} sessionId={sessionId} part={part} />;
    }
    if (part.type === 'compact_boundary') {
      return (
        <CompactBoundaryRow
          key={`compact-boundary-${i}`}
          trigger={part.trigger}
          preTokens={part.preTokens}
          postTokens={part.postTokens}
          failed={part.failed}
          error={part.error}
          requestedBy={part.requestedBy}
          contextPercent={part.contextPercent}
        />
      );
    }
    if (part.type === 'capability_approval') {
      // An agent's held destructive capability call (DOR-939). The same card a
      // person answers on the dashboard, rendered inline — approving it resolves
      // the same approval through the capability decision route, and the agent's
      // held call resumes in this turn. Once the agent has stopped waiting, the
      // card becomes a terminal note: the request outlives the hold (DOR-987).
      if (part.outcome === 'timeout') {
        return (
          <CapabilityApprovalTimedOut
            key={`capability-approval-${part.approval.approvalId}`}
            title={approvalHeading(part.approval)}
          />
        );
      }
      return (
        <ApprovalCard
          inChat
          key={`capability-approval-${part.approval.approvalId}`}
          approval={part.approval}
        />
      );
    }
    if (part.type === 'mcp_signin') {
      // An OAuth sign-in the agent asked for (DOR-1004). The link and its custody
      // disclosure live here, on a card, instead of in the agent's prose — and
      // the card is what brings the agent back once the sign-in lands.
      return <McpSigninCard key={`mcp-signin-${part.agentId}-${part.flowId}`} part={part} />;
    }
    if (part.type === 'image') {
      return <MessageImage key={`image-${part.attachmentId}-${i}`} part={part} />;
    }
    // Everything below is a tool call. The narrowing is asserted rather than
    // assumed: this used to be a bare comment saying "at this point
    // part.type === 'tool_call'", and the day a member was added to
    // `MessagePartSchema` that comment became false — an unhandled part fell
    // through and rendered as a broken tool card reading properties it does not
    // have. A guard costs one branch and turns that class of bug into nothing
    // on screen, which is the right outcome for a part a client is too old to
    // understand (ADR 260901-135657).
    if (part.type !== 'tool_call') return null;
    const toolPart = part;
    if (toolPart.interactiveType === 'approval' && toolPart.status === 'pending') {
      if (toolPart.toolCallId === inputZoneToolCallId) {
        return (
          <CompactPendingRow
            key={toolPart.toolCallId}
            type="approval"
            toolName={toolPart.toolName}
            toolInput={toolPart.input}
          />
        );
      }
      const isActive = toolPart.toolCallId === activeToolCallId;
      return (
        <ApprovalPrompt
          key={toolPart.toolCallId}
          ref={isActive ? approvalRefCallback : undefined}
          sessionId={sessionId}
          toolCallId={toolPart.toolCallId}
          toolName={toolPart.toolName}
          input={toolPart.input || ''}
          timeoutMs={toolPart.timeoutMs}
          approvalStartedAt={toolPart.approvalStartedAt}
          approvalRemainingMs={toolPart.approvalRemainingMs}
          approvalParked={toolPart.approvalParked}
          approvalDisplayName={toolPart.approvalDisplayName}
          approvalDescription={toolPart.approvalDescription}
          approvalBlockedPath={toolPart.approvalBlockedPath}
          approvalInputComplete={toolPart.approvalInputComplete}
          approvalDecisionReason={toolPart.approvalDecisionReason}
          approvalHasSuggestions={toolPart.approvalHasSuggestions}
          approvalAlwaysAllowScope={toolPart.approvalAlwaysAllowScope}
          approvalAlwaysAllowBreadth={toolPart.approvalAlwaysAllowBreadth}
          approvalAlwaysAllowAdds={toolPart.approvalAlwaysAllowAdds}
          approvalStartedByProgram={toolPart.approvalStartedByProgram}
          approvalRequestCode={toolPart.approvalRequestCode}
          isActive={isActive}
          onDecided={onToolDecided ? () => onToolDecided(toolPart.toolCallId) : undefined}
          allowsDenyReason={allowsDenyReason}
        />
      );
    }
    // An answered approval leaves a record where it was asked. The record is
    // the point, so the line renders regardless of what the tool-call auto-hide
    // setting does to the tool card beneath it.
    const receipt = receiptGroups.get(i);
    if (receipt) {
      if (receipt.leadIndex !== i) return null; // Its lead already speaks for it.
      const members = receipt.indices
        .map((index) => parts[index])
        .filter((member) => member.type === 'tool_call');
      return (
        <AskReceiptRow
          key={`approval-receipt-${toolPart.toolCallId}`}
          outcome={receipt.outcome}
          reasonGiven={receipt.reasonGiven}
          members={members}
          lead={toolPart}
        >
          {members.map((member) => (
            <ToolCallWithApp
              key={member.toolCallId}
              part={member}
              sessionId={sessionId}
              autoHide={autoHideToolCalls}
              expandToolCalls={expandToolCalls}
            />
          ))}
        </AskReceiptRow>
      );
    }
    // Gated on `interactiveType` ALONE. A question whose `questions` array
    // failed to parse is still a question — the producers decide that, by tool
    // name — and gating on the array sent it to the plain tool card, where it
    // rendered as `AskUserQuestion` with raw JSON input and no ending at all
    // (DOR-1293). It has no options to offer, which is what `?? []` says.
    if (toolPart.interactiveType === 'question') {
      if (toolPart.toolCallId === inputZoneToolCallId) {
        return (
          <CompactPendingRow
            key={toolPart.toolCallId}
            type="question"
            toolName={toolPart.toolName}
            toolInput={toolPart.input}
          />
        );
      }
      const isActive = toolPart.toolCallId === activeToolCallId;
      return (
        <QuestionPrompt
          key={toolPart.toolCallId}
          ref={isActive ? questionRefCallback : undefined}
          sessionId={sessionId}
          toolCallId={toolPart.toolCallId}
          questions={toolPart.questions ?? []}
          // The empty-record fallback is what collapses the card for a client
          // that did not submit the answer itself — it has no answers to show,
          // but the question is over. It must NOT survive a question that ended
          // WITHOUT one: an empty record reads as "answered, details unknown",
          // and that is how a question nobody answered came back green
          // (DOR-1293). `questionOutcome` is the one field that can tell the two
          // apart; where nothing set it, the old rule stands.
          answers={toolPart.answers ?? (isSettledQuestion(toolPart) ? {} : undefined)}
          outcome={questionEnding(toolPart)}
          result={toolPart.result}
          isActive={isActive}
          focusedOptionIndex={isActive ? focusedOptionIndex : -1}
          onDecided={
            onToolDecided ? (answers) => onToolDecided(toolPart.toolCallId, answers) : undefined
          }
        />
      );
    }
    // A message to another chat, a spin-off started, or a chat stopped: drawn
    // as conversation, never as a tool card, so neither "Auto-hide tool calls"
    // nor a tool group can hide it (spec `spin-off-chats` §6).
    if (isMessagingToolName(toolPart.toolName)) {
      return (
        <SentChatCard
          key={toolPart.toolCallId}
          part={toolPart}
          sent={sent}
          {...(message.timestamp ? { at: message.timestamp } : {})}
          {...(sessionId ? { sessionId } : {})}
        />
      );
    }
    // An agent asking the owner for an app: the owner's card sits where it
    // asked (DOR-2415). Anyone who cannot answer it sees the plain call.
    if (isConnectionRequestTool(toolPart.toolName)) {
      return (
        <ChatAgentRequest
          key={toolPart.toolCallId}
          sessionId={sessionId}
          input={toolPart.input}
          result={toolPart.result}
          fallback={
            <ToolCallWithApp
              part={toolPart}
              sessionId={sessionId}
              autoHide={autoHideToolCalls}
              expandToolCalls={expandToolCalls}
            />
          }
        />
      );
    }
    // A plain tool call: its card, plus the inline MCP App (SEP-1865) when its
    // completed result carries a `ui://` reference.
    return (
      <ToolCallWithApp
        key={toolPart.toolCallId}
        part={toolPart}
        sessionId={sessionId}
        autoHide={autoHideToolCalls}
        expandToolCalls={expandToolCalls}
      />
    );
  }

  // Group consecutive collapsible parts (thinking + non-interactive tool calls) into runs.
  // Runs exceeding COLLAPSE_THRESHOLD get wrapped in CollapsibleRun.
  type Segment = { type: 'single'; index: number } | { type: 'run'; indices: number[] };
  const segments: Segment[] = [];
  let currentRun: number[] = [];

  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const isCollapsible = isCollapsiblePart(p);
    if (isCollapsible) {
      currentRun.push(i);
    } else {
      if (currentRun.length > 0) {
        segments.push(
          currentRun.length === 1
            ? { type: 'single', index: currentRun[0] }
            : { type: 'run', indices: [...currentRun] }
        );
        currentRun = [];
      }
      segments.push({ type: 'single', index: i });
    }
  }
  if (currentRun.length > 0) {
    segments.push(
      currentRun.length === 1
        ? { type: 'single', index: currentRun[0] }
        : { type: 'run', indices: [...currentRun] }
    );
  }

  return (
    <>
      {segments.map((seg) => {
        if (seg.type === 'single') {
          const part = parts[seg.index];
          if (isCollapsiblePart(part)) {
            // Single collapsible item still gets vertical breathing room from text
            return (
              <div key={`spacer-${seg.index}`} className="my-3">
                {renderPart(part, seg.index)}
              </div>
            );
          }
          return renderPart(part, seg.index);
        }
        const elements = seg.indices.map((i) => renderPart(parts[i], i));
        return (
          <div key={`run-${seg.indices[0]}`} className="my-3">
            {show === 'work' ? elements : <CollapsibleRun>{elements}</CollapsibleRun>}
          </div>
        );
      })}
      {/* The turn's own record of what it touched. It sits after the parts, at
          the turn level, because that is what lets it outlive the tool cards
          above it once they auto-hide.

          `_streaming` marks the in-progress bubble — the turn that is running
          right now — which is what keeps the strip's live row up through the
          gaps between tool calls instead of collapsing and reopening on each
          one. A message read back from history never carries it, so a reopened
          transcript shows the settled summary and nothing moves. */}
      {/* Only where the cards above it can hide themselves. A DM's reply has
          none, and the Work tab shows every step, so there its "show all"
          would open nothing that is not already on screen (DOR-3075). */}
      {show === 'all' && (
        <TouchChipStrip
          parts={parts}
          sessionId={sessionId}
          turnActive={message._streaming === true}
        />
      )}
    </>
  );
}

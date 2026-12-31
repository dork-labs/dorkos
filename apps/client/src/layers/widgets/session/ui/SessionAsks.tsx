/**
 * The prompt that takes the session's composer while it waits for an answer.
 *
 * `Conversation.Composer`'s `asks` slot, filled by the one surface that has
 * one: a session's inline prompt REPLACES the box, because there is nothing to
 * type into while the agent is parked on a question. A channel draws its Asks
 * in the lane instead — one card, in the place the work is happening (§4.1's
 * dedupe rule).
 *
 * @module widgets/session/ui/SessionAsks
 */
import { useMemo, useRef, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import { Square } from 'lucide-react';
import type { ToolCallState } from '@/layers/shared/model/chat-message-types';
import { ApprovalPrompt, AskStack, QuestionPrompt, useAnswerAsk } from '@/layers/features/ask';
import { cn } from '@/layers/shared/lib';
import { Button } from '@/layers/shared/ui';
import type { InteractiveToolHandle, OneByOne } from '@/layers/features/chat';
import { AskSlot } from './AskSlot';

/** The request box gives way on a short window, but always shows a few lines. */
const GROUP_BOX_CLASS = 'max-h-[clamp(4.75rem,20dvh,20rem)] md:max-h-[clamp(4.75rem,30dvh,20rem)]';

interface SessionAsksProps {
  sessionId: string;
  /** The active tool call — guaranteed non-null by the parent's mode check. */
  activeInteraction: ToolCallState;
  pendingApprovals: ToolCallState[];
  /** Whether the group card shows, and how to move between it and one card. */
  oneByOne: OneByOne;
  focusedOptionIndex: number;
  /**
   * Whether the page-wide keys answer the card now (`useInteractiveShortcuts`). Until then its key
   * hints are hidden and keep their space, so nothing moves when they show.
   */
  keysReady?: boolean;
  onToolRef: (handle: InteractiveToolHandle | null) => void;
  onToolDecided: (toolCallId: string, answers?: Record<string, string>) => void;
  /**
   * How many messages are still queued behind this card. This prompt replaces
   * the whole composer, queue panel included, so without a mark here the person
   * sees their queued messages disappear at the one moment that looks like
   * loss. They are safe; this says so and nothing more.
   */
  queueDepth?: number;
  /**
   * Whether this session's runtime can deliver a free-text deny reason to the
   * agent. Passed straight through to `ApprovalPrompt` — see its own prop for
   * why (DOR-825).
   */
  allowsDenyReason?: boolean;
  /** The asking agent's name, when this session has one; the card's title names it (DOR-4117). */
  agentName?: string;
  /**
   * Stop the turn this card is holding (DOR-3202). The card replaces the
   * composer, its Stop button included, so without this a person's only way
   * out of a waiting turn was to answer it. Stop withdraws the card and ends
   * the turn, through the composer's own Stop (its queue question included).
   */
  onStop?: () => void;
  /** A Stop already sent has not settled yet; the button waits rather than re-arms. */
  stopPending?: boolean;
}

/**
 * Draw the prompt this session is parked on: one card at a time, whatever is waiting.
 *
 * Two or more tool requests are one group card, and "One by one" swaps it for the first of them on
 * its own. A question is drawn alone, with a line for the tools that wait after it.
 *
 * @param props - The prompt in front, the tool requests waiting, and what is queued.
 */
export function SessionAsks({
  sessionId,
  activeInteraction,
  pendingApprovals,
  oneByOne,
  focusedOptionIndex,
  keysReady = true,
  onToolRef,
  onToolDecided,
  queueDepth = 0,
  allowsDenyReason = true,
  agentName,
  onStop,
  stopPending = false,
}: SessionAsksProps) {
  // Forward submitted question answers so they're persisted onto the tool-call
  // part immediately — otherwise the inline answered row briefly shows the
  // generic "N questions answered" until history reloads. (Approvals pass none.)
  const handleDecided = (answers?: Record<string, string>) => {
    const { toolCallId, interactiveType } = activeInteraction;
    // Answered from the card itself, so focus was on it: the next card takes it.
    if (interactiveType === 'approval' && pressedOnRef.current === toolCallId)
      moveFocusRef.current = true;
    onToolDecided(toolCallId, answers);
  };

  const { grouped } = oneByOne;
  // Focus moves only after the person's own press on a card here, never when one goes away by itself.
  const moveFocusRef = useRef(false);
  const pressedOnRef = useRef<string | null>(null);
  const isApproval = activeInteraction.interactiveType === 'approval';
  const takeFocus = () => {
    const asked = moveFocusRef.current && isApproval;
    moveFocusRef.current = false;
    const { activeElement } = document;
    // The card that had focus is gone by now. Focus somewhere else is where the person went.
    return asked && (activeElement === null || activeElement === document.body);
  };

  // The burst form, in place of the batch bar it replaced: two or more
  // approvals queued in this session read as one decision and are answered
  // once.
  //
  // Through the SHARED mutation, not a second copy of the two transport calls:
  // this used to swallow a refusal into `console.error`, so an answer the
  // server rejected looked exactly like one it took. `useAnswerAsk` writes the
  // receipts, takes them back when the server says no, and hands back the
  // sentence to show.
  const { answerAll, isAnswering, error } = useAnswerAsk();
  // From the network a group is allowed one request at a time, and `isAnswering` rests between them.
  const [sending, setSending] = useState(false);
  const [sentIds, setSentIds] = useState<readonly string[]>([]);
  const burst = useMemo(
    () =>
      pendingApprovals.map((call) => ({
        sessionId,
        // The panel holds tool calls, not fleet envelopes; only the ids reach
        // the transport, and the directory is the session's own.
        cwd: '',
        interaction: {
          type: 'approval' as const,
          id: call.toolCallId,
          // Zero rather than a clock read: only the ids reach the transport
          // from here, and a `Date.now()` in a render body is an unstable value
          // the rules of React are right to object to. The burst card in the
          // TRAY draws from real envelopes and has real times.
          startedAt: call.approvalStartedAt ?? 0,
          remainingMs: call.timeoutMs ?? 0,
          toolName: call.toolName,
          input: call.input ?? '',
          inputComplete: call.approvalInputComplete,
          hasSuggestions: call.approvalHasSuggestions ?? false,
        },
      })),
    [pendingApprovals, sessionId]
  );
  /** Answer the prompts the group card drew, by the ids it hands back. */
  const sendAll = async (ids: readonly string[], decision: 'allow' | 'deny') => {
    setSending(true);
    setSentIds(ids);
    const drawn = burst.filter((ask) => ids.includes(ask.interaction.id));
    await answerAll(drawn, decision).finally(() => setSending(false));
  };
  // The group can be down to one card by the time an answer fails, and that card says so too.
  const groupError = !grouped && sentIds.includes(activeInteraction.toolCallId) ? error : null;
  const waiting = pendingApprovals.length;
  const counts = isApproval && !grouped && waiting > 1;
  const toolsAfterQuestion = isApproval ? 0 : waiting;
  const swapCard = () => {
    moveFocusRef.current = true;
    if (grouped) oneByOne.start();
    else oneByOne.seeAll();
  };

  return (
    <>
      <div>
        <AnimatePresence mode="wait" initial={false}>
          {grouped ? (
            <AskSlot key="group" takeFocus={takeFocus}>
              <AskStack
                headline={`${waiting} tools are waiting on you`}
                items={pendingApprovals.map((call) => ({
                  id: call.toolCallId,
                  toolName: call.toolName,
                  input: call.input ?? '',
                  inputComplete: call.approvalInputComplete,
                  description: call.approvalDescription,
                  decisionReason: call.approvalDecisionReason,
                  blockedPath: call.approvalBlockedPath,
                  requestCode: call.approvalRequestCode,
                  startedByProgram: call.approvalStartedByProgram,
                  clock: {
                    timeoutMs: call.timeoutMs,
                    startedAt: call.approvalStartedAt,
                    remainingMs: call.approvalRemainingMs,
                    parked: call.approvalParked,
                  },
                }))}
                boxClassName={GROUP_BOX_CLASS}
                onAllowAll={(ids) => void sendAll(ids, 'allow')}
                onDenyAll={(ids) => void sendAll(ids, 'deny')}
                isAnswering={isAnswering || sending}
                error={error}
              />
            </AskSlot>
          ) : (
            <AskSlot
              key={activeInteraction.toolCallId}
              takeFocus={takeFocus}
              data-prompt-keys-for={activeInteraction.toolCallId}
              className={cn(!keysReady && '[&_[data-slot=kbd]]:invisible')}
              // Someone using this card stays on it when another request arrives.
              onFocusCapture={isApproval ? oneByOne.keep : undefined}
              onPress={() => (pressedOnRef.current = activeInteraction.toolCallId)}
            >
              {isApproval ? (
                <ApprovalPrompt
                  ref={onToolRef}
                  sessionId={sessionId}
                  toolCallId={activeInteraction.toolCallId}
                  toolName={activeInteraction.toolName}
                  input={activeInteraction.input || ''}
                  isActive
                  onDecided={handleDecided}
                  timeoutMs={activeInteraction.timeoutMs}
                  approvalStartedAt={activeInteraction.approvalStartedAt}
                  approvalRemainingMs={activeInteraction.approvalRemainingMs}
                  approvalParked={activeInteraction.approvalParked}
                  approvalInputComplete={activeInteraction.approvalInputComplete}
                  approvalDisplayName={activeInteraction.approvalDisplayName}
                  approvalDescription={activeInteraction.approvalDescription}
                  approvalBlockedPath={activeInteraction.approvalBlockedPath}
                  approvalDecisionReason={activeInteraction.approvalDecisionReason}
                  approvalHasSuggestions={activeInteraction.approvalHasSuggestions}
                  approvalAlwaysAllowScope={activeInteraction.approvalAlwaysAllowScope}
                  approvalAlwaysAllowBreadth={activeInteraction.approvalAlwaysAllowBreadth}
                  approvalAlwaysAllowAdds={activeInteraction.approvalAlwaysAllowAdds}
                  approvalStartedByProgram={activeInteraction.approvalStartedByProgram}
                  approvalRequestCode={activeInteraction.approvalRequestCode}
                  agentName={agentName}
                  allowsDenyReason={allowsDenyReason}
                />
              ) : activeInteraction.interactiveType === 'question' &&
                activeInteraction.questions ? (
                <QuestionPrompt
                  ref={onToolRef}
                  sessionId={sessionId}
                  toolCallId={activeInteraction.toolCallId}
                  questions={activeInteraction.questions}
                  answers={activeInteraction.answers}
                  isActive
                  focusedOptionIndex={focusedOptionIndex}
                  onDecided={handleDecided}
                />
              ) : null}
            </AskSlot>
          )}
        </AnimatePresence>
      </div>
      {groupError && <p className="text-status-error text-2xs px-1 pt-1">{groupError}</p>}
      {(queueDepth > 0 || onStop !== undefined || grouped || counts || toolsAfterQuestion > 0) && (
        <div className="flex flex-wrap items-center gap-x-2 px-1 pt-2">
          {counts && (
            <p role="status" className="text-muted-foreground text-xs tabular-nums">
              1 of {waiting}
            </p>
          )}
          {/* One place for both, so going there and back is the same spot. Two buttons, though: the
              pressed one goes away, which is what lets the card take the focus. */}
          {(grouped || counts) && (
            <Button
              key={grouped ? 'one-by-one' : 'see-all'}
              variant="ghost"
              size="sm"
              // A yes for the whole list is on its way, so there is no list to go through.
              disabled={grouped && (isAnswering || sending)}
              onClick={swapCard}
              className="text-muted-foreground hover:text-foreground"
            >
              {grouped ? 'One by one' : 'See all'}
            </Button>
          )}
          {toolsAfterQuestion > 0 && (
            <p className="text-muted-foreground text-xs">
              {toolsAfterQuestion === 1
                ? '1 tool waits after this question.'
                : `${toolsAfterQuestion} tools wait after this question.`}
            </p>
          )}
          {queueDepth > 0 && (
            <p className="text-muted-foreground text-xs">
              {queueDepth === 1
                ? '1 message sends once you answer.'
                : `${queueDepth} messages send once you answer.`}
            </p>
          )}
          {onStop !== undefined && (
            <Button
              variant="ghost"
              size="sm"
              onClick={onStop}
              loading={stopPending}
              loadingLabel="Stopping…"
              // Named outright: the busy label rides in the button hidden, and
              // not every engine leaves hidden text out of the name.
              aria-label={stopPending ? 'Stopping…' : 'Stop'}
              className="text-muted-foreground hover:text-foreground ml-auto"
            >
              <Square className="size-(--size-icon-xs)" /> Stop
            </Button>
          )}
        </div>
      )}
    </>
  );
}

/**
 * One Ask, drawn from what the fleet-wide stream carries.
 *
 * The adopter every surface outside the transcript uses: the header pill, the
 * home triage header, the sidebar's rows, and the room's live lane all render
 * this, so answering is the same gesture wherever a person happens to be
 * standing. The transcript keeps rendering the full prompts instead — it has the
 * whole conversation around them, and a question's form belongs there.
 *
 * @module features/ask/ui/InteractionAsk
 */
import { useEffect, useRef, useState } from 'react';
import { approvalRequestParts, canAllowRequest } from '@dorkos/shared/approval-request';
import type { InteractionPendingEvent } from '@dorkos/shared/interaction-events';
import { useConfig } from '@/layers/entities/config';
import { useAskReceipt } from '@/layers/entities/attention';
import { useNow } from '@/layers/shared/model';
import {
  ApprovalAnswerNote,
  ApprovalRequest,
  ApprovalRequestBox,
  ApprovalRequestNotes,
  ApprovalRequestPath,
  ApprovalRequestText,
  Button,
  RequestCode,
} from '@/layers/shared/ui';
import { askHeadline } from '../lib/ask-headline';
import { formatAskTimeLeft } from '../lib/format-time-left';
import { useAnswerAsk } from '../model/use-answer-ask';
import { AskCard } from './AskCard';
import { AskReceiptLine } from './AskReceiptLine';
import { StartedByProgramLine } from './StartedByProgramLine';

/** What {@link InteractionAsk} takes. */
export interface InteractionAskProps {
  /** The prompt to draw. */
  ask: InteractionPendingEvent;
  /** What to call the asking agent, when the surface holds the roster. */
  agentName?: string;
  /** Whether this card is the keyboard shortcut's current target. */
  isActive?: boolean;
  /** Take focus on mount — set only by the shortcut that deliberately moved here. */
  autoFocus?: boolean;
  /** Where "Open session" should go; absent hides the action. */
  onOpenSession?: (sessionId: string) => void;
  className?: string;
}

/** Whether an MCP server's prompt has fields or a link, which only its chat draws. */
function needsForm(
  interaction: Extract<InteractionPendingEvent['interaction'], { type: 'elicitation' }>
): boolean {
  if (interaction.url !== undefined || interaction.mode === 'url') return true;
  const properties = interaction.requestedSchema?.properties;
  // Only a form known to ask for nothing is answered here.
  return !(
    typeof properties === 'object' &&
    properties !== null &&
    Object.keys(properties).length === 0
  );
}

/** How often the countdown re-reads the clock. */
const TICK_MS = 1000;

/**
 * A prompt, its time left, and the two answers.
 *
 * It never steals focus: it arrives with the message-entrance grammar and sits
 * there. `A` and `D` answer it only while focus is inside the card, and the only
 * thing that puts focus there is a person pressing `⌘⇧Y` or clicking it.
 *
 * When the prompt is answered — here, in another window, or by the clock — the
 * actions are removed in the same commit the receipt appears. The design rule is
 * "never a button that does nothing", and this is what it is implemented as.
 */
export function InteractionAsk({
  ask,
  agentName,
  isActive = false,
  autoFocus = false,
  onOpenSession,
  className,
}: InteractionAskProps) {
  const answerContext = useConfig().data?.approvalAnswerContext;
  const remotely = answerContext?.answerNeedsStepUp === true;
  const networkApproval = answerContext?.onNetwork === true && ask.interaction.type === 'approval';
  const now = useNow(TICK_MS);
  // Fixed at mount, so the legacy fallback below cannot drift with the tick.
  const [mountedAt] = useState(() => Date.now());
  const receipt = useAskReceipt(ask.interaction.id);
  const { answer, isAnswering, error } = useAnswerAsk();
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (autoFocus) cardRef.current?.focus();
  }, [autoFocus]);

  const { interaction } = ask;
  // **Anchored to the START, not to what was left when this arrived.**
  // `remainingMs` is the budget minus the time already spent, so
  // `startedAt + remainingMs` lands in the past for anything more than half way
  // through — a question listed six minutes into its ten was born expired
  // (DOR-1330 review). The server stamps `timeoutMs` on every kind for exactly
  // this.
  //
  // No live DTO reaches the fallback below: `listPendingInteractions` is the
  // sole producer and it stamps a budget on every unparked one, computing it
  // fresh on each read rather than replaying a stored value — so even a DTO
  // rebuilt from a durable event that predates the field arrives with one. The
  // branch is kept only so a hand-built or third-party DTO renders honestly,
  // counting from NOW, which is the only honest reading of a bare remainder.
  //
  // A prompt is PARKED once its countdown is out, and a card that ARRIVES parked
  // must read exactly like one that parked while somebody was looking at it
  // (spec `ask-parks-on-timeout` §9). Two facts say the same thing, so both are
  // read: the server drops `timeoutMs` and stamps `parked` on a prompt it
  // already knows has run out, and a card holding an older DTO gets there on its
  // own clock. Either way the countdown becomes `null` and the draining bar has
  // no budget to draw against — the agent is waiting, not running out of time.
  const declaredMs = interaction.timeoutMs;
  const deadline =
    declaredMs === undefined
      ? mountedAt + interaction.remainingMs
      : interaction.startedAt + declaredMs;
  const secondsRun = Math.max(0, Math.ceil((deadline - now) / 1000));
  const parked = interaction.parked === true || secondsRun <= 0;
  const secondsLeft = parked ? null : secondsRun;
  const budgetMs = parked ? undefined : declaredMs;

  // A tool request leads with what will run. A form is read and answered in its chat.
  const approval = interaction.type === 'approval' ? interaction : undefined;
  const parts = approval && approvalRequestParts(approval);
  const allowable =
    parts !== undefined
      ? canAllowRequest(parts.request) && !networkApproval
      : interaction.type === 'elicitation' && !needsForm(interaction);
  // What can't be answered yes here leads to the chat instead.
  const chatFirst =
    receipt === undefined &&
    ((parts !== undefined && !canAllowRequest(parts.request)) ||
      (interaction.type === 'elicitation' && !allowable));
  const openChat = onOpenSession && (
    <Button
      size="sm"
      variant={chatFirst ? 'primary' : 'ghost'}
      data-slot="ask-open-session"
      onClick={() => onOpenSession(ask.sessionId)}
    >
      Open chat
    </Button>
  );

  return (
    <AskCard.Root
      ref={cardRef}
      isActive={isActive}
      isResolved={receipt !== undefined}
      {...(receipt === undefined
        ? {
            ...(allowable ? { onAllow: () => void answer(ask, 'allow') } : {}),
            onDeny: () => void answer(ask, 'deny'),
          }
        : {})}
      className={className}
      data-testid="interaction-ask"
      data-interaction-id={interaction.id}
      data-session-id={ask.sessionId}
    >
      <div className="flex min-w-0 items-center gap-2">
        <AskCard.Face asker={ask} />
        <AskCard.Headline className="min-w-0 flex-1 break-words">
          <ApprovalRequestText text={askHeadline(ask, agentName)} />
        </AskCard.Headline>
      </div>

      {approval && parts && (
        <div className="mt-2 space-y-1.5">
          {canAllowRequest(parts.request) ? (
            <ApprovalRequestBox label="Request">
              <ApprovalRequest request={parts.request} />
            </ApprovalRequestBox>
          ) : (
            <ApprovalRequest request={parts.request} />
          )}
          <ApprovalRequestPath request={parts.request} path={approval.blockedPath} />
          <ApprovalRequestNotes notes={parts.notes} />
          {approval.startedByProgram && <StartedByProgramLine />}
        </div>
      )}
      {interaction.type === 'elicitation' && (
        <div className="mt-2 space-y-1.5">
          <ApprovalRequestNotes
            notes={[
              { from: 'server', serverName: interaction.serverName, text: interaction.message },
            ]}
          />
          {chatFirst && <p>Open the chat to read and answer this request.</p>}
        </div>
      )}

      {receipt === undefined && (
        <div className="mt-2">
          <AskCard.Countdown
            secondsLeft={secondsLeft}
            {...(budgetMs !== undefined ? { timeoutMs: budgetMs } : {})}
            elapsedMs={Math.max(0, now - interaction.startedAt)}
            label={formatAskTimeLeft(secondsLeft)}
          />
        </div>
      )}

      {remotely && interaction.type === 'approval' && interaction.requestCode && (
        <RequestCode code={interaction.requestCode} />
      )}
      {interaction.type === 'approval' && receipt === undefined && (
        <ApprovalAnswerNote context={answerContext} />
      )}
      {error && <p className="text-status-error text-2xs mt-2">{error}</p>}

      <div className="mt-2">
        {receipt ? (
          <AskReceiptLine receipt={receipt} />
        ) : (
          <AskCard.Actions>
            {chatFirst && openChat}
            {allowable && (
              <Button
                size="sm"
                data-slot="ask-allow"
                disabled={isAnswering}
                aria-busy={isAnswering || undefined}
                onClick={() => void answer(ask, 'allow')}
              >
                Allow
              </Button>
            )}
            <Button
              size="sm"
              variant="secondary"
              data-slot="ask-deny"
              disabled={isAnswering}
              aria-busy={isAnswering || undefined}
              onClick={() => void answer(ask, 'deny')}
            >
              {interaction.type === 'question' ? 'Skip' : 'Don’t allow'}
            </Button>
            {!chatFirst && openChat}
          </AskCard.Actions>
        )}
      </div>
    </AskCard.Root>
  );
}

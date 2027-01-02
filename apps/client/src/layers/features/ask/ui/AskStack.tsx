/**
 * A burst of prompts from one agent, as one card.
 *
 * Five files to read is one decision, not five, and answering it five times is
 * the failure the shipped batch bar existed to prevent. This is that behaviour
 * with the card's own chrome: one headline, every request in full and numbered,
 * and one **Allow all** below them.
 *
 * Presentational on purpose — it takes the requests and the two handlers rather
 * than reaching for a store. Two surfaces draw it from two different shapes
 * (the tray from the fleet-wide list, the session's input zone from the tool
 * calls it already holds), and neither should have to convert into the other's.
 *
 * @module features/ask/ui/AskStack
 */
import { useMemo } from 'react';
import { approvalRequestParts, canAllowRequest } from '@dorkos/shared/approval-request';
import { useConfig } from '@/layers/entities/config';
import type { AskReceipt } from '@/layers/entities/attention';
import { useStillAnswers } from '@/layers/shared/model';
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
import { approvalToolName } from '../lib/ask-headline';
import { useAskCountdown, type AskClock } from '../model/use-ask-countdown';
import { useSettledYes } from '../model/use-settled-yes';
import { AskCard, type AskerRef } from './AskCard';
import { AskReceiptLine } from './AskReceiptLine';
import { AskTimeAnnouncer, AskTimeLeft } from './AskTimeLeft';
import { StartedByProgramLine } from './StartedByProgramLine';

/** One request inside a burst. */
export interface AskStackItem {
  /** The interaction id — the stable key, and what an answer names. */
  id: string;
  /** The tool the agent asked to run. */
  toolName: string;
  /** The call's input, as the card holds it. */
  input: string;
  /** True when the runtime received the call's arguments. */
  inputComplete?: boolean;
  /** A note that came with the request. */
  description?: string;
  /** Why it was asked. */
  decisionReason?: string;
  /** The path that made it ask. */
  blockedPath?: string;
  /** Display-only code from the server, matching the confirmation sheet. */
  requestCode?: string;
  /** Whether a program's key started this work: the card says so. */
  startedByProgram?: boolean;
  /** When it runs out. The card counts down to the first one that does. */
  clock?: Omit<AskClock, 'id'>;
}

/** What {@link AskStack} takes. */
export interface AskStackProps {
  /** The prompts in this burst. Same session, all approvals, all still waiting. */
  items: readonly AskStackItem[];
  /** The one sentence at the top. */
  headline: string;
  /** The prompt whose asker's face this wears. Omitted draws no face. */
  asker?: AskerRef;
  /** Allow the prompts on this card, by the ids it drew. */
  onAllowAll: (ids: readonly string[]) => void;
  /** Refuse the prompts on this card, by the ids it drew. */
  onDenyAll: (ids: readonly string[]) => void;
  /** Where "Open chat" goes, for a burst that has to be answered one by one. */
  onOpenChat?: () => void;
  /** Height cap of the box the requests scroll in. */
  boxClassName?: string;
  /** True while an answer is in flight. */
  isAnswering?: boolean;
  /** Whatever went wrong with the last answer. */
  error?: string | null;
  className?: string;
}

/**
 * One agent's burst of approvals, every one of them drawn whole.
 *
 * **Allow all** is offered only when every request on the card can be read, and
 * it answers exactly the ones drawn. A burst with a request the card can't show
 * is answered one by one.
 */
export function AskStack({
  items,
  headline,
  asker,
  onAllowAll,
  onDenyAll,
  onOpenChat,
  boxClassName = 'max-h-80',
  isAnswering = false,
  error,
  className,
}: AskStackProps) {
  const answerContext = useConfig().data?.approvalAnswerContext;
  const remotely = answerContext?.answerNeedsStepUp === true;
  const requests = useMemo(
    () => items.map((item) => ({ item, ...approvalRequestParts(item) })),
    [items]
  );
  const allShown = requests.every(({ request }) => canAllowRequest(request));
  const allowable = allShown && answerContext?.onNetwork !== true;
  const ids = items.map((item) => item.id);
  // A press already on its way when the list changed was meant for the list before it.
  const { cardRef, mayAllow, settled } = useSettledYes(ids.join('\n'));
  const countdown = useAskCountdown(
    items.flatMap(({ id, clock }) => (clock ? [{ id, ...clock }] : [])),
    items.length === 0
  );
  const answersRef = useStillAnswers(true);
  if (items.length === 0) return null;
  const allowAll = () => {
    if (mayAllow()) onAllowAll(ids);
  };
  const denyAll = () => onDenyAll(ids);

  return (
    <AskCard.Root
      ref={cardRef}
      {...(isAnswering ? {} : { ...(allowable ? { onAllow: allowAll } : {}), onDeny: denyAll })}
      className={className}
      data-testid="ask-stack"
      data-ask-count={String(items.length)}
    >
      <div className="flex min-w-0 items-center gap-2">
        {asker !== undefined && <AskCard.Face asker={asker} />}
        <AskCard.Headline className="min-w-0 flex-1 break-words">{headline}</AskCard.Headline>
      </div>

      <div className="mt-2">
        <ApprovalRequestBox
          label={`${items.length} requests`}
          count={items.length}
          className={boxClassName}
        >
          <ol className="space-y-4">
            {requests.map(({ item, request, notes }, index) => (
              <li key={item.id} data-slot="ask-stack-request" className="min-w-0 space-y-1">
                <p className="font-medium [overflow-wrap:anywhere]">
                  {index + 1}. <ApprovalRequestText text={approvalToolName(item.toolName)} />
                </p>
                <ApprovalRequest request={request} />
                <ApprovalRequestPath request={request} path={item.blockedPath} />
                <ApprovalRequestNotes notes={notes} />
                {remotely && item.requestCode && <RequestCode code={item.requestCode} />}
              </li>
            ))}
          </ol>
        </ApprovalRequestBox>
      </div>

      {items.some((item) => item.startedByProgram) && (
        <div className="mt-2">
          <StartedByProgramLine many />
        </div>
      )}
      <div className="mt-2 empty:hidden">
        <AskTimeLeft countdown={countdown} />
      </div>
      <AskTimeAnnouncer countdown={countdown} />

      {!allShown && (
        <p className="mt-2">Some requests can’t be shown here. Answer them one by one.</p>
      )}
      <ApprovalAnswerNote context={answerContext} {...(allowable ? {} : { confirms: null })} />
      {error && <p className="text-status-error text-2xs mt-2">{error}</p>}

      {/* Positioned, so the answers' own offsets are read from here. */}
      <div ref={answersRef} className="relative mt-2">
        <AskCard.Actions>
          {!allShown && onOpenChat && (
            <Button size="sm" data-slot="ask-open-session" onClick={onOpenChat}>
              Open chat
            </Button>
          )}
          {allowable && (
            <Button
              size="sm"
              data-slot="ask-allow-all"
              disabled={isAnswering}
              aria-disabled={!settled || undefined}
              className="transition-opacity duration-150"
              onClick={allowAll}
            >
              Allow all {items.length}
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            data-slot="ask-deny-all"
            disabled={isAnswering}
            onClick={denyAll}
          >
            Don’t allow any
          </Button>
        </AskCard.Actions>
      </div>
    </AskCard.Root>
  );
}

/** A burst just answered, saying how it ended while it leaves. */
export function SettledAskStack({
  headline,
  asker,
  receipt,
}: Pick<AskStackProps, 'headline' | 'asker'> & { receipt: AskReceipt }) {
  return (
    <AskCard.Root isResolved data-testid="ask-stack-settled">
      <div className="flex min-w-0 items-center gap-2">
        {asker !== undefined && <AskCard.Face asker={asker} />}
        <AskCard.Headline className="min-w-0 flex-1 break-words">{headline}</AskCard.Headline>
      </div>
      <div className="mt-2">
        <AskReceiptLine receipt={receipt} />
      </div>
    </AskCard.Root>
  );
}

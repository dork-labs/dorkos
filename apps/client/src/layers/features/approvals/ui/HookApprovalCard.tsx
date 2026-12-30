import { useEffect, useId, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { ApprovalStepUpNote } from './ApprovalStepUpNote';
import { Button } from '@/layers/shared/ui';
import { AskCard, askExitTransition } from '@/layers/features/ask';
import { useGrantApproval, useDenyApproval } from '../model/use-approval-decision';
import {
  holdDecidedApproval,
  releaseDecidedApproval,
  useRecordedApprovalDecision,
  type ApprovalDecision,
} from '../model/settling-approvals';
import { readHookDisclosure } from '../lib/hook-disclosure';
import { agentLabelFrom } from '../lib/agent-label';
import type { SettledCard } from '../model/use-settled-card';
import type { ApprovalCardProps } from './ApprovalCard';
import { ApprovalAnswers } from './ApprovalAnswers';
import { ApprovalRequesterRow } from './ApprovalRequesterRow';
import { RequestingAgent } from './RequestingAgent';
import { HookDisclosure } from './HookDisclosure';

/** Whole hook review: one body scroll, with title/count and answers outside it. */
export function HookApprovalCard({
  approval,
  onNetwork,
  settled,
  fonts,
  onDecided,
  focusOnOpen = true,
}: ApprovalCardProps & SettledCard) {
  const title = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  // Only as it opens: becoming the first card later must not take focus from the person.
  const [focusTitle] = useState(focusOnOpen);
  const grant = useGrantApproval();
  const deny = useDenyApproval();
  const reducedMotion = useReducedMotion();
  const decision = useRecordedApprovalDecision(approval.approvalId);
  const disclosure = readHookDisclosure(approval.detail);
  const complete = !approval.cannotAllow && disclosure !== undefined;
  const count = disclosure?.hooks.length;
  const label = approval.packageLabel ?? 'This package';
  const deciding = grant.isPending || deny.isPending;
  useEffect(() => {
    if (!focusTitle) return;
    const frame = requestAnimationFrame(() => title.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [focusTitle]);
  function answer(kind: ApprovalDecision) {
    const deferred = kind !== 'denied' && approval.answerNeedsStepUp !== false;
    const openedFrom =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const record = () => {
      onDecided?.(approval.approvalId);
      holdDecidedApproval(approval, kind);
    };
    if (!deferred) record();
    const callbacks = {
      onError: () => {
        releaseDecidedApproval(approval.approvalId);
        if (deferred) requestAnimationFrame(() => openedFrom?.isConnected && openedFrom.focus());
      },
    };
    if (kind === 'denied') deny.mutate({ approvalId: approval.approvalId }, callbacks);
    else
      grant.mutate(
        { approvalId: approval.approvalId, ...(deferred ? { receipt: approval, onDecided } : {}) },
        callbacks
      );
  }
  return (
    <motion.div
      data-approval-id={approval.approvalId}
      className="min-w-0 overflow-hidden"
      style={fonts}
      exit={{
        opacity: 0,
        height: 0,
        transition: askExitTransition({
          decided: !!decision,
          reducedMotion: reducedMotion === true,
        }),
      }}
    >
      <div
        data-slot="approval-card"
        role="group"
        tabIndex={-1}
        aria-labelledby={titleId}
        className="focus-ring-inset border-border bg-background @container/hook-card flex max-h-[var(--hook-card-max-height,min(42rem,80dvh))] min-w-0 scroll-mt-3 flex-col overflow-hidden rounded-xl border"
      >
        <header className="shrink-0 space-y-1.5 p-4 pb-3">
          <h3
            ref={title}
            id={titleId}
            tabIndex={-1}
            className="focus-ring text-foreground text-sm leading-snug font-medium [overflow-wrap:anywhere]"
          >
            {label} wants to run code on this computer
          </h3>
          <ApprovalRequesterRow
            approval={approval}
            decided={!!decision}
            showCode={approval.answerNeedsStepUp === true}
          >
            <span className="flex max-w-full min-w-0 items-center gap-x-1">
              {count !== undefined && (
                <>
                  <span data-slot="hook-count" className="shrink-0">
                    {count} {count === 1 ? 'hook' : 'hooks'}
                  </span>
                  <span aria-hidden>·</span>
                </>
              )}
              {approval.requestedBy ? (
                <span title={agentLabelFrom(approval.requestedBy)} className="min-w-0 truncate">
                  Asked by {agentLabelFrom(approval.requestedBy)}
                </span>
              ) : (
                <RequestingAgent
                  requestedBy={approval.requestedBy}
                  hasAgentPath={approval.hasAgentPath}
                  origin={approval.origin}
                />
              )}
            </span>
          </ApprovalRequesterRow>
        </header>
        {complete ? (
          <div
            role="region"
            aria-label="Hook details"
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Keyboard users must be able to scroll the full disclosure.
            tabIndex={0}
            className="min-h-0 overflow-y-auto overscroll-contain px-4 pb-3"
          >
            <HookDisclosure disclosure={disclosure} />
          </div>
        ) : (
          <p className="text-muted-foreground px-4 pb-3 text-xs">
            {approval.requestText === undefined
              ? 'This request can’t be shown in full. Decline it, then choose Ask again in the Inbox.'
              : "This request can't be shown in full, so it can't be allowed yet."}
          </p>
        )}
        <footer className="border-border bg-background shrink-0 border-t p-4 pt-3">
          {!decision && (
            <ApprovalStepUpNote className="mb-2" approval={approval} onNetwork={onNetwork} />
          )}
          {decision ? (
            <AskCard.Receipt
              data-slot="approval-resolved"
              tone={decision === 'denied' ? 'denied' : 'allowed'}
            >
              {decision === 'denied' ? 'Not allowed' : 'Hooks allowed'}
            </AskCard.Receipt>
          ) : (
            <ApprovalAnswers settled={settled} className="@container/hook-actions">
              <div className="flex flex-col gap-2 @[28rem]/hook-actions:flex-row-reverse">
                {complete && (
                  <Button
                    data-slot="approval-allow"
                    className="min-h-11 flex-1"
                    disabled={deciding}
                    aria-busy={deciding || undefined}
                    onClick={() => answer('granted')}
                  >
                    {count === 1 ? 'Allow this hook' : `Allow these ${count} hooks`}
                  </Button>
                )}
                <Button
                  data-slot="approval-deny"
                  variant="secondary"
                  className="min-h-11 flex-1"
                  disabled={deciding}
                  aria-busy={deciding || undefined}
                  onClick={() => answer('denied')}
                >
                  Decline
                </Button>
              </div>
            </ApprovalAnswers>
          )}
        </footer>
      </div>
    </motion.div>
  );
}

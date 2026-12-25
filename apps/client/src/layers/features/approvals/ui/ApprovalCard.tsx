import { ApprovalStepUpNote } from './ApprovalStepUpNote';
import { HookApprovalCard } from './HookApprovalCard';
import { useId, type ReactNode } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { Lock } from 'lucide-react';
import {
  approvalHeading,
  OUTSIDE_WORDS_SUMMARY_NOTE,
  type PendingApproval,
} from '@dorkos/shared/approval-schemas';
import { revealHiddenCharacters } from '@dorkos/shared/marketplace-schemas';
import { getPermissionArea, isFloorArea } from '@dorkos/shared/permissions';
import { Badge, Button, RequestCode } from '@/layers/shared/ui';
import { useNow } from '@/layers/shared/model';
import { cn } from '@/layers/shared/lib';
import {
  AskCard,
  askExitTransition,
  formatTimeLeft,
  NETWORK_ALWAYS_ALLOW_LINE,
} from '@/layers/features/ask';
import { useConfig, useOnNetwork } from '@/layers/entities/config';
import { PaidActionMarker } from '@/layers/entities/connectors';
import { agentLabelFrom } from '../lib/agent-label';
import { useGrantApproval, useDenyApproval } from '../model/use-approval-decision';
import { useDismissSuggestion, useSuggestionDismissed } from '../model/use-dismiss-suggestion';
import {
  holdDecidedApproval,
  releaseDecidedApproval,
  useRecordedApprovalDecision,
  type ApprovalDecision,
} from '../model/settling-approvals';
import { ApprovalMarkReasonLine } from './ApprovalMarkReasonLine';
import { ApprovalMarketplaceSummary } from './ApprovalMarketplaceSummary';
import { ApprovalServiceAction } from './ApprovalServiceAction';
import { ApprovalSpendLine, SPEND_LIMIT_CODE, spendReceipt } from './ApprovalSpend';
import { ApprovalSubject } from './ApprovalSubject';
import { RequestingAgent } from './RequestingAgent';

/** Past this, a card has no deadline worth counting down: it waits for the person. */
const NO_DEADLINE_AFTER_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * What a card says where its countdown goes. A row that never runs out (a
 * package Full held back, DOR-3427) says it waits rather than counting years.
 *
 * @param expiresAt - The approval's expiry.
 * @param now - The current time in epoch milliseconds.
 */
function approvalTimeLeft(expiresAt: string, now: number): string {
  if (Date.parse(expiresAt) - now > NO_DEADLINE_AFTER_MS) return 'waiting for you';
  return formatTimeLeft(expiresAt, now);
}

const staggerItem = {
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0 },
} as const;

/** How each tier reads on the badge. */
const TIER_LABEL = {
  observe: 'Read only',
  act: 'Changes things',
  destructive: 'Cannot be undone',
} as const;

/**
 * The answer buttons: 44px tall and full width on a phone, where they stack
 * with Allow first; small and in a row from the tablet breakpoint up, where
 * they sit beside the summary. `md:h-7` has to be stated because the Button
 * base carries its own `md:h-8`.
 */
const ANSWER_BUTTON = 'h-11 w-full px-2.5 text-xs md:h-7 md:w-auto';

/** The line a floor-area card shows in place of Always allow. */
export const FLOOR_AREA_LINE = 'Always allow isn’t offered here. This always needs your yes.';

/**
 * The line a card suggesting Always allow shows: the true count, from the
 * server.
 *
 * @param count - One-time Allows for this agent and action in the last week.
 */
function suggestionLine(count: number): string {
  return `You’ve allowed this ${count} ${count === 1 ? 'time' : 'times'} this week.`;
}

/**
 * The receipt line after an answer.
 *
 * @param decision - What the person answered.
 * @param agentLabel - Who asked, as the card names them.
 * @param title - The action, as the card names it.
 */
function receiptFor(
  decision: NonNullable<ReturnType<typeof useRecordedApprovalDecision>>,
  agentLabel: string,
  title: string
): string {
  if (decision === 'granted-always') return `Always allowed for ${agentLabel}: ${title}`;
  if (decision === 'spend-refused') return 'Not allowed';
  return decision === 'granted' ? 'Allowed once' : 'Not allowed';
}

export interface ApprovalCardProps {
  /** The approval waiting on a decision. */
  approval: PendingApproval;
  /**
   * Called when the receipt is shown: immediately at the desk, after confirmation remotely.
   *
   * The buttons are gone by the next render, so whoever owns the surrounding
   * list uses this to put focus somewhere real — otherwise a keyboard user is
   * dropped on the body by their own decision.
   */
  onDecided?: (approvalId: string) => void;
  /** Focus the first hook title when a list opens. */
  focusOnOpen?: boolean;
  /** The card is drawn in a chat row. */
  inChat?: boolean;
}

/**
 * One thing an agent wants to do, and the three answers to it: Allow, Always
 * allow, Deny (spec `agent-permissions` D7). This is the request card.
 *
 * Everything a person needs to decide is on the card: what would run, in plain
 * words, which agent asked, how consequential it is, and how long they have.
 * Nothing is pre-selected. Allow is the filled button, because a one-time yes is
 * the easy answer to give; Always allow is quieter, because it is a setting
 * that outlives this card; Deny is a first-class answer beside them.
 *
 * ## The layout follows the CONTAINER, never the viewport
 *
 * This card renders in places of very different widths: the dashboard section
 * (~824px of content) and a narrow header panel (~424px). A viewport `sm:flex-row`
 * went horizontal in both, because the viewport is wide either way — and in the
 * narrow one the row had to fit a `shrink-0` button pair (~136px) and a `shrink-0`
 * tier badge (~110px), leaving the truncated `capabilityTitle` about 160px. On a
 * `destructive` card that is the worst thing to truncate: the title is what names
 * the irreversible action. So the breakpoint is a container query
 * (`@[34rem]/approval`), which stacks in the narrow panel and only goes horizontal
 * where a row genuinely fits. It also keeps the unclamped destructive summary
 * (below) from pushing the answers down a narrow panel, since in the
 * stacked layout they already sit under the text.
 *
 * ## A remote answer waits for confirmation
 *
 * At the desk, an answer swaps the buttons for a checkmark straight away, holds it
 * long enough to read, and only then lets the card melt out of the list. The
 * card is what confirms the decision, where the decision was made — nothing
 * navigates and no toast is needed to say a normal thing went normally.
 *
 * The swap is optimistic, so it is also reversible: a refusal the server would
 * not accept puts the buttons back rather than leaving a checkmark over a
 * request that is still sitting there answerable. Remote yeses wait for the
 * server before showing a receipt: a cancelled confirmation allows nothing.
 *
 * ## Always allow is offered, or explained, never silently missing
 *
 * Always allow writes this action as Allowed for this agent, through the same
 * permission service Settings uses. The server says whether a card may offer it
 * (`alwaysOffered`), by the same three rules the grant route refuses on, so this
 * card never re-derives them. On a floor area (Safety limits, Permissions,
 * Reach & secrets) one line says why it is missing instead of drawing a gap. On
 * a request DorkOS cannot attribute to an agent, or an action with no area, it
 * is simply absent: no setting would help, and the card already says who asked.
 *
 * ## After three one-time Allows, Always allow is suggested, once
 *
 * When the server says so (`suggestAlways`: this person answered Allow three
 * times in a week for this same agent and action, and never said "Not now"),
 * Always allow gets a quiet highlight and one line says why, with a "Not now"
 * that turns it off for that agent and action for good. Allow stays first and
 * stays the filled button: the suggestion makes the lasting answer easy to
 * see, never the easy one to hit by accident. It is never a badge, never
 * counted anywhere, and never on a floor area, where Always allow is not
 * offered at all.
 *
 * ## A request past Blocked says so, in the agent's own words
 *
 * When an agent asked past a Blocked permission with `request_permission`, the
 * card says the area is blocked for it and quotes the reason it gave. Quoted,
 * never paraphrased: it is the agent's claim, and the card must not dress it up
 * as DorkOS's own.
 *
 * ## A connected-app action says what it does
 *
 * When the server describes the action (`serviceAction`: a Gmail deletion, a
 * Slack post), the heading is the action in plain words, and under it sit the
 * app's logo and the account, the arguments as label and value, and, when it
 * the service marks high risk, one line saying so (DOR-2504). That block takes the
 * summary's place: the summary says the same thing in one sentence for the
 * surfaces that have no card.
 */
export function ApprovalCard(props: ApprovalCardProps) {
  const context = useConfig().data?.approvalAnswerContext;
  // Stream and transcript cards are neutral. Server config classifies this
  // browser without another list read replacing the arriving request.
  const approval =
    props.approval.answerNeedsStepUp === undefined && context
      ? {
          ...props.approval,
          answerNeedsStepUp: context.answerNeedsStepUp,
          answeringFrom: context.answeringFrom,
        }
      : props.approval;
  return approval.capabilityId === 'harness.project_hooks' ? (
    <HookApprovalCard {...props} approval={approval} />
  ) : (
    <CapabilityApprovalCard {...props} approval={approval} />
  );
}

/** The permission-change capability; allowing one lasts, so the desk confirms it too. */
const CHANGE_PERMISSION_CAPABILITY = 'permissions.change';

/** The settings-change capability; its sentence leads with the riskiest setting. */
const CONFIG_PATCH_CAPABILITY_ID = 'operator.config_patch';

/**
 * Whether the card must wait for the server before drawing its receipt.
 *
 * `answerNeedsStepUp` describes the card, not each answer: at this computer it
 * is false for an ordinary card, yet once an owner exists the server still holds
 * Always allow, and any allow on a permission change, for a password. A receipt
 * drawn at the click would sit behind that sheet and claim a change that may
 * never happen. Waiting costs the owner-less desk one round trip: its 200 comes
 * straight back and the receipt is drawn then.
 */
function waitsForServer(approval: PendingApproval, kind: ApprovalDecision): boolean {
  if (kind === 'denied') return false;
  return (
    approval.answerNeedsStepUp !== false ||
    kind === 'granted-always' ||
    approval.capabilityId === CHANGE_PERMISSION_CAPABILITY
  );
}

function CapabilityApprovalCard({ approval, onDecided, inChat }: ApprovalCardProps) {
  const now = useNow(30_000);
  const grant = useGrantApproval();
  const deny = useDenyApproval();
  const dismissSuggestion = useDismissSuggestion();
  const suggestionDismissed = useSuggestionDismissed(approval.approvalId);
  const deciding = grant.isPending || deny.isPending;
  // A desk answer the server may hold for a password: the sheet asks the person
  // to check this card's code, so the card shows it while that answer is out.
  const awaitingSheet = grant.isPending && grant.variables?.receipt !== undefined;
  const reducedMotion = useReducedMotion();
  // **The answer is read, never stored.** There is no local decision state here
  // on purpose: an answer belongs to the request, not to one mounted card, and
  // three copies of this component can be on screen at once. Keeping it local
  // is what let a card that did not itself answer — the transcript's, which the
  // refetch never unmounts — draw the receipt for the length of the hold and
  // then revert to offering buttons on a decided request.
  const decision = useRecordedApprovalDecision(approval.approvalId) ?? null;

  /**
   * Show the answer, tell the list focus is about to lose its button, and send
   * it. A rejected mutation hands the card back: `use-approval-decision` already
   * says what went wrong, and the buttons have to be answerable again for that
   * sentence to be actionable.
   */
  const answer = (kind: ApprovalDecision, send: (callbacks: { onError: () => void }) => void) => {
    const deferred = waitsForServer(approval, kind);
    const openedFrom =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!deferred) {
      onDecided?.(approval.approvalId);
      holdDecidedApproval(approval, kind);
    }
    send({
      onError: () => {
        releaseDecidedApproval(approval.approvalId);
        if (deferred) requestAnimationFrame(() => openedFrom?.isConnected && openedFrom.focus());
      },
    });
  };

  const agentLabel = approval.requestedBy ? agentLabelFrom(approval.requestedBy) : 'this agent';
  // A paid run (DOR-4204 spec §4): money on the card, Allow once only.
  const spend = approval.serviceAction?.spend;
  const spendLineId = useId();
  // A send that hides a recipient is decline-only too (DOR-4592); it keeps its action's name.
  const heading =
    approval.cannotAllow && !approval.serviceAction
      ? `${approval.packageLabel ?? 'This package'} wants to run commands`
      : spend
        ? 'Run a paid action'
        : approval.marketplaceSummary
          ? `Review what’s in ${approval.marketplaceSummary.packages.map((pkg) => revealHiddenCharacters(JSON.stringify(pkg.name))).join(', ')}`
          : (approval.serviceAction?.actionName ?? approval.capabilityTitle);
  // A card that says why it asks says it once: the note a package card's summary opens with goes.
  const summary =
    approval.markReason && approval.summary.startsWith(OUTSIDE_WORDS_SUMMARY_NOTE)
      ? approval.summary.slice(OUTSIDE_WORDS_SUMMARY_NOTE.length)
      : approval.summary;
  const areaLabel = approval.area ? (getPermissionArea(approval.area)?.label ?? null) : null;
  // A floor area never offers Always allow, and says why; every other reason it
  // is absent needs no sentence (see the component docblock).
  const floor = approval.area !== null && isFloorArea(approval.area);
  // From the network an answer is Allow once or Deny (DOR-2969): Always allow is
  // neither offered nor suggested, and one line says where it lives.
  const onNetwork = useOnNetwork();
  const offersAlways = approval.alwaysOffered && !onNetwork && !approval.cannotAllow && !spend;
  const suggest =
    offersAlways && approval.suggestAlways === true && !suggestionDismissed && !decision;

  return (
    // The container is declared HERE, on the wrapper, and queried on the card
    // below. An element is never its own query container, so declaring and
    // querying on one element makes the query silently never match (verified in a
    // real engine — jsdom cannot evaluate container queries, so only the
    // ancestor-relationship assertion in the tests catches this).
    // This stays the direct child of `ApprovalList`'s stagger parent so the
    // `staggerChildren` variants still propagate.
    <motion.div
      variants={staggerItem}
      data-approval-id={approval.approvalId}
      // The card leaves under `AnimatePresence` in `ApprovalList`, which is what
      // keeps it mounted — checkmark and all — for the hold below. `height: 0`
      // needs the clip, or the card's own text spills over the one under it on
      // its way out.
      exit={{
        opacity: 0,
        height: 0,
        transition: askExitTransition({
          decided: decision !== null,
          reducedMotion: reducedMotion === true,
        }),
      }}
      className="@container/approval min-w-0 overflow-hidden"
    >
      {/* A Marketplace summary stays stacked at every width, so its answers
          come after the list rather than beside it (DOR-3070, call 10). */}
      <div
        data-slot="approval-card"
        className={cn(
          'border-status-warning-border bg-background/60 flex min-w-0 flex-col gap-2 rounded-lg border p-3',
          !approval.marketplaceSummary &&
            '@[34rem]/approval:flex-row @[34rem]/approval:items-center'
        )}
      >
        <div className="min-w-0 flex-1">
          {/* The heading names what a yes grants, so it is never cut short: on a
              narrow card it wraps and the badge moves under it (design review on
              DOR-4355 M4, after "Let someo…" at 390). */}
          <div className="flex min-w-0 flex-wrap items-center gap-2 gap-y-0.5">
            <span
              className={cn(
                'text-foreground min-w-0 text-sm font-medium break-words',
                approval.cannotAllow && 'break-all'
              )}
            >
              {heading}
            </span>
            {/* A connected-app action the service marks high risk says so once, in a
                sentence naming the app (`ApprovalServiceAction`), so the badge
                would only repeat it. Approving another agent's read request gives Read and
                nothing more, so "Changes things" would only alarm (DOR-3959). */}
            {spend && <PaidActionMarker className="shrink-0" />}
            {!approval.cannotAllow &&
              !spend &&
              !(approval.serviceAction && approval.tier === 'destructive') &&
              approval.subject?.kind !== 'agent_request' && (
                <Badge
                  size="xs"
                  className={cn(
                    'shrink-0',
                    approval.tier === 'destructive' && 'border-destructive/30 text-destructive'
                  )}
                >
                  {approval.consequence ?? TIER_LABEL[approval.tier]}
                </Badge>
              )}
          </div>
          {/* A send that hides a recipient can only be declined, and still shows
              who it was going to and why it can't be allowed (DOR-4592). */}
          {approval.cannotAllow && approval.serviceAction && (
            <ApprovalServiceAction
              action={approval.serviceAction}
              destructive={approval.tier === 'destructive'}
            />
          )}
          {!approval.cannotAllow && (
            <>
              {/* An extension's tool says which extension it is from (DOR-2685),
              right under its title. The name was checked to one plain line
              when the extension started, and is drawn as text. */}
              {approval.source && (
                <p
                  data-slot="approval-source"
                  className="text-muted-foreground mt-0.5 text-xs break-words"
                >
                  From {approval.source.name}
                </p>
              )}
              {/* WHAT this would act on, named, directly under the title — the first
              thing the eye lands on after "cannot be undone". Above the summary
              and never instead of it: the summary is still the whole sentence,
              and on a destructive card it is still never clamped. Absent when
              the server could not name the target, in which case the card reads
              exactly as it did before this existed. */}
              {/* A request past Blocked says so first, and quotes the agent. */}
              {approval.blockedRequest && (
                <p data-slot="approval-blocked-request" className="text-foreground mt-0.5 text-xs">
                  {areaLabel
                    ? `${agentLabel} is blocked from ${areaLabel} and is asking to be allowed.`
                    : `${agentLabel} is asking to be allowed.`}
                  {approval.requestReason && (
                    <>
                      {' '}
                      It says:{' '}
                      <q className="text-muted-foreground break-words">{approval.requestReason}</q>
                    </>
                  )}
                </p>
              )}
              {approval.subject && <ApprovalSubject subject={approval.subject} />}
              {spend && approval.serviceAction && (
                <p className="text-foreground mt-0.5 text-xs break-words">
                  {approval.serviceAction.actionName}
                </p>
              )}
              {approval.serviceAction && (
                <ApprovalServiceAction
                  action={approval.serviceAction}
                  destructive={approval.tier === 'destructive'}
                />
              )}
              {spend && <ApprovalSpendLine spend={spend} id={spendLineId} />}
              {/* Never clamped for an action that cannot be undone: truncating the
            consequence is how a padded argument used to push the real one out of
            view. The server caps each value and the whole sentence, so showing it
            in full is bounded. Lower tiers stay clamped — they are routine.

            WHICH sentence depends on what the card has already drawn. With a
            subject resolved, the title is the heading above and the name is in
            bold right under it, so the full summary would say both a second time
            — a wall of text exactly where a person is deciding. The server sends
            the remainder instead (`otherArguments`), and when nothing remains the
            card says nothing rather than repeating itself. Without a subject this
            is the whole summary, unchanged. A connected-app action draws none of
            it: its own block above already says everything the sentence would. */}
              {(!approval.serviceAction || approval.answerNeedsStepUp) &&
                (approval.answerNeedsStepUp
                  ? summary
                  : approval.subject
                    ? approval.otherArguments
                    : summary) !== undefined && (
                  <p
                    className={cn(
                      'text-muted-foreground mt-0.5 text-xs break-words',
                      approval.tier !== 'destructive' &&
                        !approval.answerNeedsStepUp &&
                        // A settings change names its riskiest setting in the
                        // sentence; a clamp would cut it at phone widths (DOR-4778).
                        approval.capabilityId !== CONFIG_PATCH_CAPABILITY_ID &&
                        !approval.capabilityId.startsWith('marketplace.') &&
                        'line-clamp-2'
                    )}
                  >
                    {approval.answerNeedsStepUp
                      ? summary
                      : approval.subject
                        ? approval.otherArguments
                        : summary}
                  </p>
                )}
              {/* The one argument that IS the decision, shown whole (DOR-1698).
              The summary above caps every value at 80 characters so no argument
              can crowd out another — right for a package name, wrong when the
              value is the new text of a file. It is rendered preformatted and
              scrollable rather than clamped: a person answering this has to be
              able to read all of it, and a long one must not push the buttons
              off the card. `whitespace-pre-wrap` keeps the author's own line
              breaks without letting a single long line widen the layout. On a
              phone it gets up to half the screen: the card is full width there,
              and a settings file or a script is otherwise read a few lines at a
              time (DOR-2325). */}
              {/* Mini apps, schedules and long Marketplace lists use structured
              rows (DOR-3070): every row that adds power, then a link to
              the whole list. It replaces the detail, which only restates it. */}
              {approval.marketplaceSummary ? (
                <ApprovalMarketplaceSummary
                  approvalId={approval.approvalId}
                  summary={approval.marketplaceSummary}
                />
              ) : (approval.capabilityId === 'marketplace.install' ||
                  approval.capabilityId === 'marketplace.update') &&
                approval.detail === 'DorkOS will show you what’s in it next.' ? (
                <p className="text-muted-foreground mt-1.5 text-xs">{approval.detail}</p>
              ) : (
                approval.detail !== undefined && (
                  <pre
                    data-slot="approval-detail"
                    className="border-border/60 bg-muted/40 text-muted-foreground mt-1.5 max-h-[50dvh] overflow-auto rounded-md border p-2 font-mono text-xs break-words whitespace-pre-wrap md:max-h-56"
                  >
                    {approval.capabilityId === CONFIG_PATCH_CAPABILITY_ID ? (
                      <SettingsLines detail={approval.detail} />
                    ) : (
                      breakAtDots(approval.detail)
                    )}
                  </pre>
                )
              )}
              {/* Outside the box, which holds only what changes: a name an agent
              can set, quoted and cut short by the server (DOR-4355 M4). */}
              {approval.detailNote !== undefined && (
                <p className="text-muted-foreground mt-1 text-xs break-words">
                  {approval.detailNote}
                </p>
              )}
            </>
          )}
          {/* Why it asks, on every card outside text caused (spec `fewer-asks` §8.4). */}
          {approval.markReason && (
            <ApprovalMarkReasonLine
              approval={approval}
              reason={approval.markReason}
              inChat={inChat}
            />
          )}
          {/* One shape per width, never per name (DOR-5711): on a phone, who asked
          on one line and the time under it; from md up, one line, where only
          who asked is cut and the time stays. */}
          <div
            data-slot="approval-requester-row"
            className="mt-1.5 flex min-w-0 flex-col items-start gap-1 md:flex-row md:items-center md:gap-2"
          >
            <RequestingAgent
              className="max-w-full"
              requestedBy={approval.requestedBy}
              hasAgentPath={approval.hasAgentPath}
              origin={approval.origin}
              via={approval.requestedVia}
            />
            <span className="flex shrink-0 flex-wrap items-center gap-2">
              <span className="text-muted-foreground text-xs tabular-nums">
                {approvalTimeLeft(approval.expiresAt, now)}
              </span>
              {inChat && !decision && (
                <span className="text-muted-foreground text-xs">Waiting for your yes</span>
              )}
              {(approval.answerNeedsStepUp || awaitingSheet) && approval.requestCode && (
                <RequestCode code={approval.requestCode} />
              )}
            </span>
          </div>
        </div>

        {/* The answers, or the receipt that replaces them. On a phone they
            stack full width, Allow first; from the tablet breakpoint up they
            sit in a row, end-aligned beside the summary. */}
        <div className="flex min-w-0 shrink-0 flex-col gap-1.5 md:items-start @[34rem]/approval:items-end">
          {decision ? (
            <AskCard.Receipt
              data-slot="approval-resolved"
              tone={decision === 'denied' || decision === 'spend-refused' ? 'denied' : 'allowed'}
              className="shrink-0"
            >
              {spend && decision !== 'granted-always'
                ? spendReceipt(decision, spend)
                : receiptFor(decision, agentLabel, approvalHeading(approval))}
            </AskCard.Receipt>
          ) : (
            <>
              {/* A send says which recipient it can't show, beside its list (DOR-4592). */}
              {approval.cannotAllow && !approval.serviceAction && (
                <p className="text-muted-foreground max-w-xs text-xs">
                  {"This request can't be shown in full, so it can't be allowed yet."}
                </p>
              )}
              {suggest && (
                <p
                  data-slot="approval-suggestion"
                  className="text-muted-foreground text-2xs @[34rem]/approval:text-right"
                >
                  {suggestionLine(approval.allowedThisWeek ?? 3)}{' '}
                  <button
                    type="button"
                    className="hover:text-foreground underline underline-offset-2"
                    aria-label={`Not now: stop suggesting Always allow for ${approvalHeading(approval)}`}
                    disabled={dismissSuggestion.isPending}
                    onClick={() => dismissSuggestion.mutate(approval.approvalId)}
                  >
                    Not now
                  </button>
                </p>
              )}
              <ApprovalStepUpNote approval={approval} />
              <AskCard.Actions className="w-full flex-col items-stretch gap-2 md:w-auto md:flex-row md:items-center">
                {/* A device on the network may only deny: the detail above stays, so the person sees what they refuse. */}
                {!approval.cannotAllow && !onNetwork && (
                  <Button
                    size="sm"
                    data-slot="approval-allow"
                    className={ANSWER_BUTTON}
                    disabled={deciding}
                    aria-busy={deciding || undefined}
                    aria-describedby={spend ? spendLineId : undefined}
                    onClick={() =>
                      answer('granted', (callbacks) =>
                        grant.mutate(
                          {
                            approvalId: approval.approvalId,
                            ...(waitsForServer(approval, 'granted')
                              ? { receipt: approval, onDecided }
                              : {}),
                          },
                          {
                            onError: (error) =>
                              // The limit stopped it at the tap: the card is answered, nothing spent.
                              (error as { code?: unknown } | null)?.code === SPEND_LIMIT_CODE
                                ? holdDecidedApproval(approval, 'spend-refused')
                                : callbacks.onError(),
                          }
                        )
                      )
                    }
                  >
                    {spend ? 'Allow once' : 'Allow'}
                  </Button>
                )}
                {offersAlways && (
                  <Button
                    variant="secondary"
                    size="sm"
                    data-slot="approval-always"
                    data-suggested={suggest ? 'true' : undefined}
                    className={cn(
                      ANSWER_BUTTON,
                      suggest && 'border-primary/60 bg-primary/5 text-foreground'
                    )}
                    disabled={deciding}
                    aria-busy={deciding || undefined}
                    onClick={() =>
                      answer('granted-always', (callbacks) =>
                        grant.mutate(
                          {
                            approvalId: approval.approvalId,
                            answer: 'always',
                            ...(waitsForServer(approval, 'granted-always')
                              ? { receipt: approval, onDecided }
                              : {}),
                          },
                          callbacks
                        )
                      )
                    }
                  >
                    Always allow
                  </Button>
                )}
                <Button
                  variant="secondary"
                  size="sm"
                  data-slot="approval-deny"
                  className={ANSWER_BUTTON}
                  disabled={deciding}
                  aria-busy={deciding || undefined}
                  onClick={() =>
                    answer('denied', (callbacks) =>
                      deny.mutate({ approvalId: approval.approvalId }, callbacks)
                    )
                  }
                >
                  {approval.cannotAllow && !approval.serviceAction
                    ? 'Decline'
                    : onNetwork
                      ? 'Deny'
                      : 'Don’t allow'}
                </Button>
              </AskCard.Actions>
            </>
          )}
          {/* Why Always allow is missing, said once, and only where a setting
              could never change it. */}
          {onNetwork && approval.answerNeedsStepUp !== true && !decision && (
            <p
              data-slot="approval-network-line"
              className="text-muted-foreground text-2xs flex items-center gap-1"
            >
              <Lock className="size-3" aria-hidden /> {NETWORK_ALWAYS_ALLOW_LINE}
            </p>
          )}
          {floor && !decision && !onNetwork && (
            <p
              data-slot="approval-floor-line"
              className="text-muted-foreground text-2xs max-w-xs @[34rem]/approval:text-right"
            >
              {FLOOR_AREA_LINE}
            </p>
          )}
        </div>
      </div>
    </motion.div>
  );
}

/**
 * A detail with a chance to wrap after every dot, so a long setting name on a
 * phone breaks between its parts (`runtimes.claudeCode.` then `projectAccounts`)
 * rather than mid-word (DOR-4775). Adds no characters, so a copy is the text.
 */
function breakAtDots(text: string): ReactNode {
  return text.split(/(?<=\.)/).flatMap((part, i) => (i === 0 ? [part] : [<wbr key={i} />, part]));
}

/** What the server ends a line a person must decide with (`config-patch-card.ts`). */
const NEEDS_YOU_MARK = ' (needs you)';

/**
 * A settings card's detail, one setting per block with a hanging indent, so a
 * long one that wraps on a phone sits under its own name and the next one
 * plainly starts fresh. The "(needs you)" mark never splits across lines.
 * Each block keeps its newline, so a copy is still the text (DOR-4775).
 */
function SettingsLines({ detail }: { detail: string }) {
  const lines = detail.split('\n');
  return lines.map((line, i) => {
    const marked = line.endsWith(NEEDS_YOU_MARK);
    const text = marked ? line.slice(0, -NEEDS_YOU_MARK.length) : line;
    return (
      <span key={i} className="block pl-4 -indent-4">
        {breakAtDots(text)}
        {marked && (
          <>
            {' '}
            <span className="whitespace-nowrap">{NEEDS_YOU_MARK.trim()}</span>
          </>
        )}
        {i < lines.length - 1 && '\n'}
      </span>
    );
  });
}

import { resolvePill } from '../lib/inbox-pill';
export { waitingLabel } from '../lib/inbox-pill';
import { FailingScheduleList } from './FailingScheduleList';
import { appRoutes, getActionStepUpShowing } from '@/layers/shared/lib';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { motion } from 'motion/react';
import { Check } from 'lucide-react';
import {
  Button,
  ResponsivePopover,
  ResponsivePopoverTrigger,
  ResponsivePopoverContent,
  ResponsivePopoverTitle,
} from '@/layers/shared/ui';
import { internalRoutePath, toSession } from '@/layers/shared/lib';
import { useEventStream } from '@/layers/shared/model';
import {
  describeWaitingQueue,
  useAskAgentNames,
  useSettlingAsks,
  useWaitingQueue,
} from '@/layers/entities/attention';
import { useTrustOfferStore } from '@/layers/entities/extension';
import {
  INBOX_REQUEST_TTL_MS,
  settleInboxRequest,
  useInboxRequest,
  useMarkAllRead,
  useNotifications,
  type NotificationLens,
} from '@/layers/entities/notifications';
import { useAskShortcut, useAskTrayRequest } from '@/layers/features/ask';
import { useScheduleApprovalCards } from '@/layers/features/schedule-approval';
import { InboxList } from '@/layers/features/inbox';
import { OwnerMadeQuestionHost, OwnerMadeQuestionItem } from './OwnerMadeQuestion';
import { OwnerMadeMovedItem } from './OwnerMadeMoved';
import { BrowserHandoffInboxItem, useBrowserHandoff } from '@/layers/features/browser-handoff';
import {
  ApprovalsUnavailable,
  useApprovalCards,
  DeclinedHookReviews,
  keepEscInAskLess,
} from '@/layers/features/approvals';
import { takeOffersShownInBell, useExtensionDecisionActions } from '@/layers/entities/extension';
import { usePinnedDrainBeat } from '../model/use-pinned-drain-beat';
import { InboxBellPill } from './InboxBellPill';
import { ExtensionApprovalList } from './ExtensionApprovalList';
import { WaitingGroups } from './WaitingGroups';
import { PausedConnectionList } from './PausedConnectionList';
import { keepEscInSkipConfirm, SecurityUpdateList } from './SecurityUpdateList';

/**
 * The entrance for the "All clear ✓" line — the same fade-and-rise idiom every
 * card in the Ask family arrives on (see `AskCard`'s `ENTRANCE`), reused here
 * because the beat is exactly that: one row's worth of motion, not a list.
 */
const allClearVariants = {
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0 },
} as const;

/**
 * The Inbox — one bell in the top right, on every route.
 *
 * ## Why it exists
 *
 * An agent that hits something irreversible stops and asks. Before the header
 * carried that question, the only place it appeared was a dashboard section — so
 * an agent could ask while its operator sat on `/session`, and the request would
 * time out with nobody ever told. The header is the one surface present on every
 * route and in the desktop window, which makes it the only honest home for it.
 *
 * This grew out of that marker (it was `ApprovalsIndicator`) and now carries the
 * other half too: everything that already happened. Two sections, and the
 * boundary between them is the whole design — **Needs you** is a queue of things
 * stopped and waiting on a person, with no read state, cleared only by
 * answering; **Activity** is history, with read marks, cleared by looking.
 *
 * ## The pill says one thing at a time
 *
 * Amber means exactly one thing and keeps meaning it: something is blocked on
 * you. Unread history is neutral, because spending the alarm on news that is not urgent is how
 * a marker stops being read. When several are true at once the pill reports the
 * one with a clock on it, and the popover shows them all.
 *
 * ## Why it decides in place
 *
 * Clicking opens the same {@link ApprovalList} and {@link AskList} the home
 * surface shows, in a panel over whatever the person was doing. It deliberately
 * does NOT navigate: the question is usually about the very session being
 * watched, sending someone away from it to answer yes or no loses their place,
 * and the decision window is on a clock that makes every extra step expensive.
 * On a narrow screen the panel becomes a bottom sheet (`ResponsivePopover`).
 *
 * ## What it never does
 *
 * Shows no visible chrome at all when nothing is waiting AND nothing is unread —
 * no zero badge, no decoration without signal. The one exception is a failed
 * read: "we could not check" and "nothing is waiting" look identical as empty
 * space, and the difference is an agent sitting blocked. That state is suppressed
 * while the app already knows the link is down, because the status line's
 * connection item is the signal for an outage and a second amber marker would
 * only dilute what this one means.
 */
export function InboxBell() {
  // The popover's one derivation of "what's waiting" (spec
  // `schedule-approval-experience` §C4) — capability approvals, the prompts
  // agents are parked on, and schedules an agent proposed and never armed
  // (DOR-504), all three counted by the one pill because a person does not
  // hold three queues. `items` carries the same id/kind vocabulary
  // `useAttentionSignals` builds its own signals from, so a change to what
  // counts as a blockage has one derivation to update on this read side.
  const {
    approvals,
    asks,
    schedules,
    failingSchedules = [],
    extensionApprovals,
    extensionDecisions,
    pausedConnections,
    browserHandoffId,
    securityUpdates = [],
    ownerMadeQuestion,
    ownerMadeMoved = [],
    items: waitingItems,
    isError,
    retry,
  } = useWaitingQueue();
  const { answerOffer } = useExtensionDecisionActions();
  // Answered prompts, still on screen saying how they ended. They are NOT
  // counted — nothing is waiting on them — but the pill has to stay mounted
  // while one is being said, or the receipt is torn away in the frame it
  // appears and the answer looks like a disappearance.
  const settling = useSettlingAsks();
  // The same rule for the schedule cards: a just-approved proposal leaves the
  // server's parked list within a frame, which would take the card AND this
  // group out of the tree before the receipt could be read.
  const shownSchedules = useScheduleApprovalCards(schedules);
  // …and for the capability approvals, which were the last kind still exposed
  // to it (DOR-1411): answering the last one drops it from the pending list on
  // the next refetch, and the `approvals.length > 0` guard below took the
  // `AnimatePresence` down with it, so the exit never ran. Not counted — the
  // badge and the sentences below still read the live lists.
  const shownApprovals = useApprovalCards(approvals);
  // …and for the Agent browser handoff (DOR-3112): once answered it no longer
  // counts, but its one-line receipt lives in this section and must stay readable.
  const { ended: endedHandoff } = useBrowserHandoff();
  // What to call each asking agent. The wire carries ids only, so the roster is
  // joined here — the same join the sidebar's rows make.
  const agentNames = useAskAgentNames(asks);
  // Mounted unconditionally so the unread count is live and the Inbox's SSE
  // subscriptions exist even while the popover is shut. It is the same cache
  // entry `InboxList` reads below, so this costs one request, not two.
  const { unreadCount } = useNotifications();
  const markAllRead = useMarkAllRead();
  const navigate = useNavigate();
  // `⌘⇧Y`, registered here because this widget is on every route and the tray
  // it opens is the surface that exists everywhere.
  useAskShortcut();
  const trayRequest = useAskTrayRequest();
  const inboxRequest = useInboxRequest();
  const { connectionState } = useEventStream();
  const [open, setOpen] = useState(false);
  const withdrawTrustOffers = useTrustOfferStore((state) => state.withdrawAll);
  // A "next time, on its own?" offer shows once (spec flow-multiproject
  // §7.8): whenever the Inbox closes, by its own button, Escape, or a click
  // that navigates, the offers it actually drew are dismissed. Offers drawn
  // elsewhere (the Activity page) or on another device are left alone.
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open) {
      for (const decisionId of takeOffersShownInBell()) answerOffer(decisionId, false);
    }
    wasOpen.current = open;
  }, [open, answerOffer]);
  // The slice the Activity list is showing. Set when another surface asked for
  // a filtered Inbox (a session's menu), and dropped when the panel closes —
  // a filter nobody can see is a filter that makes the next open look broken.
  const [lens, setLens] = useState<NotificationLens | undefined>(undefined);
  // The one waiting item a link asked to single out (`?inbox=<id>`, DOR-2577):
  // its row takes focus and a ring. Dropped when focus leaves that row, and on
  // close for the same reason as the lens.
  const [focusId, setFocusId] = useState<string | undefined>(undefined);

  // Somebody pressed the shortcut, or a session asked for its own notifications,
  // with nothing on screen to jump to. Opening here is the whole of "opens
  // whatever surface holds it" for a route that was showing none of them.
  //
  // Adjusted during RENDER rather than in an effect — the shape the live lane
  // uses for the same class of problem, and the reason is the same: a `setState`
  // inside an effect is the cascading render the lint rule is right to object
  // to, and React re-runs this component before committing anything, so the
  // correction costs a render pass rather than a frame of the wrong thing.
  const [seenRequest, setSeenRequest] = useState(trayRequest);
  if (seenRequest !== trayRequest) {
    setSeenRequest(trayRequest);
    setLens(undefined);
    setFocusId(undefined);
    setOpen(true);
  }
  // A request still pending when this bell mounts was made before it existed
  // (a cold-load `?inbox=` link read while the shell was loading), so it starts
  // out unseen and opens on the first render. One already answered by an
  // earlier bell, or older than the TTL, starts out seen.
  const [seenInboxRequest, setSeenInboxRequest] = useState<number | null>(() =>
    inboxRequest.pending && Date.now() - inboxRequest.requestedAt < INBOX_REQUEST_TTL_MS
      ? null
      : inboxRequest.openRequest
  );
  if (seenInboxRequest !== inboxRequest.openRequest) {
    setSeenInboxRequest(inboxRequest.openRequest);
    setLens(inboxRequest.lens);
    setFocusId(inboxRequest.focus);
    setOpen(true);
  }

  // Opened for it: tell the store, so a bell mounted later does not open again.
  useEffect(() => {
    if (seenInboxRequest !== null) settleInboxRequest();
  }, [seenInboxRequest]);

  // A parked schedule counts toward the number on the badge — it is a
  // request for a decision just like a capability approval — but the SENTENCE
  // no longer calls it one; `waitingLabel` and `describeWaitingQueue` below name a
  // schedule as a schedule. The count itself comes from `useWaitingQueue`'s
  // `items`, and `resolvePill` below is handed this SAME number rather than
  // re-summing the three lengths itself — one variable, not two arithmetic
  // expressions that happen to agree today.
  const waitingCount = waitingItems.length;
  // A failed read while the whole link is down is not news about approvals — it
  // is the same outage the connection item already reports. Staying quiet keeps
  // one amber marker in the header meaning exactly one thing.
  const linkDown = connectionState !== 'connected';
  const unreadable = waitingCount === 0 && isError && !linkDown;
  const quiet =
    waitingCount === 0 &&
    settling.length === 0 &&
    unreadCount === 0 &&
    !unreadable &&
    // …unless somebody asked for the Inbox. `⌘⇧Y` in a quiet app and "View
    // notifications" in a session's menu both set `open`, and a panel that
    // stayed unmounted because there was no news would make both of them do
    // nothing at all. It goes back to drawing nothing the moment it is closed.
    !open;

  // The beat plays when the pinned section empties, receipts and all, while
  // somebody is looking at it. The all-clear CHIME is not here: it belongs to
  // the moment the queue drains, whether or not this panel is open, so it hangs
  // off `NotificationCenter` instead (see `usePinnedDrainBeat`).
  const beating = usePinnedDrainBeat(waitingCount + settling.length, open);
  const showsPinned =
    waitingCount > 0 ||
    settling.length > 0 ||
    shownSchedules.length > 0 ||
    shownApprovals.length > 0 ||
    !!endedHandoff ||
    isError;

  const pill = resolvePill({
    waitingCount,
    approvalCount: approvals.length,
    scheduleCount: schedules.length + failingSchedules.length,
    askCount: asks.length,
    extensionCount: extensionApprovals.length,
    decisionCount: extensionDecisions.length,
    pausedCount: pausedConnections.length,
    securityCount: securityUpdates.length,
    browserHandoff: !!browserHandoffId,
    ownerMadeQuestion,
    ownerMadeMoved,
    settlingCount: settling.length,
    unreadable,
    unreadCount,
  });

  return (
    <>
      {/*
        Announcer, mounted even when nothing is waiting. A live region inserted
        into the page at the same moment as its text is not reliably read out, so
        the region has to already be there when the count arrives. Empty in the
        quiet state, which costs no layout (`sr-only`) and no pixels.
      */}
      <OwnerMadeQuestionHost />
      <span role="status" aria-live="polite" className="sr-only">
        {quiet ? '' : pill.label}
      </span>

      {!quiet && (
        <ResponsivePopover
          autoFocus
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            if (!next) {
              setLens(undefined);
              setFocusId(undefined);
              // A one-time "Next time, trust …?" offer ends with the bell
              // (spec `flow-multiproject` §9.3): it never waits for later.
              withdrawTrustOffers();
            }
          }}
        >
          <ResponsivePopoverTrigger asChild>
            <InboxBellPill
              tone={pill.tone}
              glyph={pill.glyph}
              count={pill.count}
              text={pill.text}
              label={pill.label}
            />
          </ResponsivePopoverTrigger>

          {/* Wider than the default popover: the summary of an irreversible action
              has to be readable, and the answer buttons sit on the same row. */}
          <ResponsivePopoverContent
            align="end"
            side="bottom"
            className="w-[min(30rem,calc(100vw-1.5rem))]"
            // Esc in a security fix's skip confirm means Don’t skip, never close
            // the Inbox: the popover hears Esc first, in the capture phase. In a card's
            // "Ask less next time" it closes only that.
            onEscapeKeyDown={(event) => {
              keepEscInSkipConfirm(event);
              keepEscInAskLess(event);
            }}
            // "Confirm it's you" opens over the Inbox for a change made in it; what it
            // answers is shown on the card, so the Inbox stays.
            onInteractOutside={(event) => {
              if (getActionStepUpShowing() !== null) event.preventDefault();
            }}
          >
            {/* Mobile sheet header. Returns null on desktop, where the headings
                below take over — the two are exact complements at the same
                breakpoint (768px) that decides sheet versus popover. */}
            <ResponsivePopoverTitle headerClassName="px-0">Inbox</ResponsivePopoverTitle>
            <div className="flex min-w-0 flex-col gap-3 [--hook-card-max-height:calc(90dvh-10rem)] md:[--hook-card-max-height:calc(70dvh-8rem)]">
              {showsPinned && (
                <div>
                  <h2
                    data-inbox-needs-you-heading
                    tabIndex={-1}
                    className="text-status-warning-fg sr-only text-xs font-medium tracking-widest uppercase outline-none md:not-sr-only"
                  >
                    Needs you
                  </h2>
                  {/* While only a receipt is left the count is zero, and
                      `describeWaitingQueue` has nothing to report. It says
                      what just happened instead of counting nothing.
                      (`listWaitingKinds` answers `''` for the all-zero case
                      rather than the ", and undefined are waiting on you" it
                      used to produce, so this branch is now about SAYING the
                      right thing rather than about avoiding a broken string.) */}
                  {!unreadable &&
                    (waitingCount === 0 ? (
                      <p className="text-muted-foreground text-xs md:mt-1">Answered.</p>
                    ) : (
                      <p className="text-muted-foreground text-xs md:mt-1">
                        {describeWaitingQueue({
                          approvals,
                          schedules,
                          failingSchedules,
                          asks,
                          extensionApprovals,
                          extensionDecisions,
                          pausedConnections,
                          browserHandoffId,
                          securityUpdates,
                          ownerMadeQuestion,
                          ownerMadeMoved,
                        })}
                      </p>
                    ))}
                  {/* Shown alongside the cards when a refresh failed but earlier
                      results are still on screen — the list may be out of date,
                      and saying so beats a stale count nobody thinks to question. */}
                  {isError && <ApprovalsUnavailable onRetry={retry} />}
                  {/* Extensions waiting to be turned on (DOR-2517). First, and
                      the one group here with nothing stopped behind it: a
                      short row each, answered in place, with no clock. */}
                  <ExtensionApprovalList
                    approvals={extensionApprovals}
                    focusId={focusId}
                    onFocusSpent={() => setFocusId(undefined)}
                    onOpenSettings={() => {
                      setOpen(false);
                      void navigate({ ...appRoutes.home(), search: { settings: 'extensions' } });
                    }}
                  />
                  {/* Everything else waiting, under a project heading per
                      project when two or more have something (spec
                      flow-multiproject §6.3): prompts first (their window is
                      ten minutes), then capability requests (two hours), then
                      what extensions ask, then parked schedules (no clock). */}
                  <WaitingGroups
                    asks={asks}
                    hasSettlingAsks={settling.length > 0}
                    approvals={shownApprovals}
                    decisions={extensionDecisions}
                    schedules={shownSchedules}
                    focusId={focusId}
                    onFocusSpent={() => setFocusId(undefined)}
                    agentNames={agentNames}
                    onOpenSession={(sessionId) => {
                      setOpen(false);
                      void navigate(toSession({ session: sessionId }));
                    }}
                    onNavigate={(path) => {
                      // Only a page this app serves (a core route or an
                      // extension's `/x/<id>/…` page): the server checked the
                      // link, and this checks it again at the router's door.
                      const target = internalRoutePath(path);
                      if (!target) return;
                      setOpen(false);
                      void navigate({ href: target });
                    }}
                    onScheduleNavigate={() => setOpen(false)}
                  />
                  {/* Connections paused until their owner confirms what they
                      send (DOR-3271): after the approvals, only you can answer. */}
                  {failingSchedules.length > 0 && (
                    <FailingScheduleList schedules={failingSchedules} />
                  )}
                  <PausedConnectionList items={pausedConnections} />
                  {/* Security fixes on offer for installed packages (DOR-3069):
                      a decision only the person makes, with no clock. */}
                  <SecurityUpdateList
                    updates={securityUpdates}
                    onUpdate={(installPath) => {
                      setOpen(false);
                      void navigate({
                        ...appRoutes.marketplace(),
                        search: { view: 'installed', ...(installPath && { update: installPath }) },
                      });
                    }}
                  />
                  {/* An agent's stopped until a person answers (DOR-3218). The card
                      carries its buttons, so it works with the chat closed. */}
                  <BrowserHandoffInboxItem />
                  <OwnerMadeQuestionItem open={ownerMadeQuestion} onAnswer={() => setOpen(false)} />
                  <OwnerMadeMovedItem agents={ownerMadeMoved} onChoose={() => setOpen(false)} />
                </div>
              )}

              {beating && (
                <motion.p
                  data-slot="inbox-all-clear"
                  variants={allClearVariants}
                  initial="initial"
                  animate="animate"
                  className="text-muted-foreground text-control flex min-h-7 items-center gap-1.5"
                >
                  <Check className="text-status-success size-3.5 shrink-0" aria-hidden />
                  All clear
                </motion.p>
              )}

              <DeclinedHookReviews enabled={open} />

              {/* History, always drawn: the Inbox is the one place a person can
                  go to find out what happened while they were away, and a
                  section that hides itself when empty makes them wonder where
                  it went. It says "Nothing yet" instead. */}
              <div>
                <div className="flex min-w-0 items-center justify-between gap-2">
                  <h2 className="text-muted-foreground sr-only text-xs font-medium tracking-widest uppercase md:not-sr-only">
                    {lens === undefined ? 'Activity' : 'Activity · this chat'}
                  </h2>
                  <div className="ml-auto flex items-center gap-1">
                    {lens !== undefined && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-muted-foreground h-6 px-2 text-xs"
                        onClick={() => setLens(undefined)}
                      >
                        Show everything
                      </Button>
                    )}
                    {/* Only when the list is unfiltered. The mutation is
                        fleet-global — it marks every unread notification, not
                        the ones on screen — so under a session header the
                        button would read as "mark this session read" and
                        silently clear the whole Inbox. */}
                    {unreadCount > 0 && lens === undefined && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-muted-foreground h-6 px-2 text-xs"
                        onClick={() => markAllRead.mutate()}
                        disabled={markAllRead.isPending}
                      >
                        Mark all read
                      </Button>
                    )}
                  </div>
                </div>
                <div className="mt-1">
                  <InboxList lens={lens} inBell focusId={focusId} onOpened={() => setOpen(false)} />
                </div>
              </div>
            </div>
          </ResponsivePopoverContent>
        </ResponsivePopover>
      )}
    </>
  );
}

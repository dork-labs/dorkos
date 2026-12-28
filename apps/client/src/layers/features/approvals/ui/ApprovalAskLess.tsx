/**
 * "Ask less next time": the lasting changes that would have kept a card from being raised (spec
 * `fewer-asks` §8.4), in a strip under everything else on the card, its answers included. So
 * opening it, confirming and saving never move an answer, and nothing in it answers the request.
 *
 * @module features/approvals/ui/ApprovalAskLess
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import type { ApprovalAskLess as AskLess, PendingApproval } from '@dorkos/shared/approval-schemas';
import type { AskLessConfirmWords } from '@dorkos/shared/permissions';
import { cn } from '@/layers/shared/lib';
import { useListedAskLess } from '@/layers/entities/attention';
import { useSettingsDeepLink } from '@/layers/shared/model';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
} from '@/layers/shared/ui';
import {
  ASK_LESS_AWAY,
  ASK_LESS_FAILED,
  ASK_LESS_FIRST_LINE,
  ASK_LESS_SAVED,
  ASK_LESS_SAVED_ALOUD,
  ASK_LESS_TRIGGER,
  ASK_LESS_UNDO,
  ASK_LESS_UNDO_FAILED,
  ASK_LESS_WAITING,
  linkCopy,
  saveCopy,
} from '../lib/ask-less-copy';
import { useAskLessSave, type SaveableOffer } from '../model/use-ask-less-save';

/** The strip's slot, which the Inbox looks for when Esc is pressed. */
const ASK_LESS_SLOT = 'approval-ask-less';

/**
 * For the popover that holds the cards: Esc in an open strip closes the strip, never the Inbox. The
 * popover hears Esc first, in the capture phase.
 *
 * @param event - The popover's Esc.
 */
export function keepEscInAskLess(event: { target: EventTarget | null; preventDefault(): void }) {
  const target = event.target as Element | null;
  if (target?.closest?.(`[data-slot="${ASK_LESS_SLOT}"][data-open]`)) event.preventDefault();
}

/** A quiet text button: 44px tall on a phone, 24px from a tablet up. */
const QUIET_BUTTON =
  'focus-ring text-muted-foreground hover:text-foreground min-h-11 rounded-sm text-xs font-medium md:min-h-6';

/** One change: what it does, and its control beside it, or under it on a narrow card. */
function Row({
  title,
  lines,
  failure,
  children,
}: {
  title: string;
  lines: string[];
  failure?: string | undefined;
  children: ReactNode;
}) {
  return (
    <div
      data-slot="ask-less-row"
      className="grid gap-x-4 gap-y-2 @[34rem]/approval:grid-cols-[minmax(0,1fr)_11.5rem] @[34rem]/approval:items-center"
    >
      <div className="min-w-0 text-xs [overflow-wrap:anywhere]">
        <p className="text-foreground font-medium">{title}</p>
        {lines.map((line) => (
          <p key={line} className="text-muted-foreground mt-0.5">
            {line}
          </p>
        ))}
        {failure && (
          <p role="alert" className="text-destructive mt-0.5">
            {failure}
          </p>
        )}
      </div>
      <div className="flex min-w-0 items-center gap-3 @[34rem]/approval:justify-end">
        {children}
      </div>
    </div>
  );
}

/** The app's own question, for a DorkOS with no owner account to ask for a password. */
function ConfirmDialog({
  words,
  open,
  onConfirm,
  onCancel,
}: {
  words: AskLessConfirmWords;
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader className="text-left">
          <AlertDialogTitle className="[overflow-wrap:anywhere]">{words.question}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 [overflow-wrap:anywhere]">
              {words.lines.map((line) => (
                <p key={line}>{line}</p>
              ))}
              {words.warning && <p className="text-status-warning-fg">{words.warning}</p>}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{words.action}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** A change the card saves itself, once the person confirms it. */
function SaveRow({ offer, sheetConfirms }: { offer: SaveableOffer; sheetConfirms: boolean }) {
  const copy = saveCopy(offer);
  const { state, ask, confirm, cancel, undo } = useAskLessSave(offer, sheetConfirms);
  const saved = useRef<HTMLSpanElement>(null);
  const isSaved = state.at === 'saved';
  // Off the button and onto "Saved", so a second Enter does nothing.
  useEffect(() => {
    if (isSaved) saved.current?.focus();
  }, [isSaved]);
  const button = useRef<HTMLButtonElement>(null);
  const was = useRef(state.at);
  // The dialog and Undo each take what had focus with them, so the row's button gets it.
  useEffect(() => {
    if (!isSaved && (was.current === 'confirming' || was.current === 'saved')) {
      button.current?.focus();
    }
    was.current = state.at;
  }, [state.at, isSaved]);
  const waiting = state.at === 'confirming' || state.at === 'saving';
  return (
    <Row
      title={copy.title}
      lines={copy.lines}
      failure={
        state.at === 'failed'
          ? ASK_LESS_FAILED
          : isSaved && state.undoFailed
            ? ASK_LESS_UNDO_FAILED
            : undefined
      }
    >
      {isSaved ? (
        <>
          <span
            ref={saved}
            tabIndex={-1}
            className="text-foreground flex min-h-11 items-center gap-1 text-xs outline-none md:min-h-7"
          >
            <Check className="size-(--size-icon-xs)" aria-hidden /> {ASK_LESS_SAVED}
          </span>
          {state.undo && (
            <button
              type="button"
              className={QUIET_BUTTON}
              aria-label={copy.undoName}
              aria-disabled={state.undoing}
              onClick={undo}
            >
              {ASK_LESS_UNDO}
            </button>
          )}
        </>
      ) : (
        <Button
          ref={button}
          type="button"
          variant="secondary"
          size="sm"
          // Still focusable while it waits, so the sheet can hand focus back to it.
          className={cn(
            'h-auto min-h-11 max-w-full px-2.5 py-1 text-xs whitespace-normal md:min-h-7',
            waiting && 'opacity-50'
          )}
          aria-label={waiting ? undefined : copy.buttonName}
          aria-disabled={waiting}
          aria-busy={waiting || undefined}
          onClick={ask}
        >
          {/* Both labels share one cell, so the button keeps its width. */}
          <span className="inline-grid justify-items-center">
            <span className={cn('col-start-1 row-start-1', waiting && 'invisible')}>
              {copy.button}
            </span>
            <span
              className={cn('col-start-1 row-start-1', !waiting && 'invisible')}
              aria-hidden={!waiting}
            >
              {ASK_LESS_WAITING}
            </span>
          </span>
        </Button>
      )}
      <span role="status" className="sr-only">
        {isSaved ? ASK_LESS_SAVED_ALOUD : ''}
      </span>
      <ConfirmDialog
        words={copy.confirm}
        open={state.at === 'confirming'}
        onConfirm={confirm}
        onCancel={cancel}
      />
    </Row>
  );
}

/** The changes, or where they can be made. */
function Panel({
  approval,
  askLess,
  agent,
}: {
  approval: PendingApproval;
  askLess: AskLess;
  agent: string;
}) {
  const settings = useSettingsDeepLink();
  if (askLess.onlyAtThisComputer) {
    return <p className="text-foreground text-xs">{ASK_LESS_AWAY}</p>;
  }
  return askLess.offers.map((offer) => {
    if (offer.kind === 'trust-place' || offer.kind === 'outside-text-off') {
      return (
        <SaveRow key={offer.kind} offer={offer} sheetConfirms={askLess.sheetConfirms === true} />
      );
    }
    const copy = linkCopy(offer, approval.markReason, agent);
    const section =
      offer.kind === 'trust-pick' ? `trusted-sources:${offer.connectionId}` : 'trusted-sources';
    return (
      <Row key={offer.kind} title={copy.title} lines={copy.lines}>
        <button
          type="button"
          className={cn(QUIET_BUTTON, 'text-foreground underline underline-offset-2')}
          onClick={() => settings.open('permissions', section)}
        >
          {copy.link}
        </button>
      </Row>
    );
  });
}

/**
 * The strip: closed, one quiet button; open, the panel under it.
 *
 * @param props.approval - The card.
 * @param props.agent - What the card calls the agent.
 * @param props.settled - Whether the card may be used yet; until then the strip keeps its place.
 */
export function ApprovalAskLess({
  approval,
  agent,
  settled,
}: {
  approval: PendingApproval;
  agent: string;
  settled: boolean;
}) {
  const listed = useListedAskLess(approval.approvalId);
  // Kept from when it is first known, which for a card that arrives live is after it is drawn: a
  // later read may offer less, and must not take "Saved" and its Undo away.
  const [kept, setKept] = useState(approval.askLess);
  // A strip that came late would push the answers of a card that grows upwards. So a card that may
  // still get one holds its place from the start, and a card that settled without one stays so.
  const mayCome = kept !== undefined || (approval.markReason?.kind === 'reads' && listed !== null);
  const [heldPlace, setHeldPlace] = useState<boolean>();
  if (settled && heldPlace === undefined) setHeldPlace(mayCome);
  const place = heldPlace ?? mayCome;
  if (!kept && listed && place) setKept(listed);
  const askLess = kept && (kept.offers.length > 0 || kept.onlyAtThisComputer) ? kept : undefined;
  const [open, setOpen] = useState(false);
  // Closing hides the panel and keeps it, so a change it saved can still be undone.
  const [opened, setOpened] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  if (!place) return null;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!open) return;
    // A dialog's keys come up through React too; they are not the panel's.
    if (!event.currentTarget.contains(event.target as Node)) return;
    if (event.key !== 'Tab') event.stopPropagation();
    if (event.key !== 'Escape') return;
    setOpen(false);
    trigger.current?.focus();
  };

  return (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- Esc closes the panel and hands focus back; every control inside is its own button.
    <div
      data-slot={ASK_LESS_SLOT}
      data-open={open || undefined}
      aria-hidden={!askLess || undefined}
      onKeyDown={onKeyDown}
      className={cn('min-w-0 md:mt-1', (!settled || !askLess) && 'invisible')}
    >
      <button
        ref={trigger}
        type="button"
        className={QUIET_BUTTON}
        aria-expanded={open}
        aria-controls={opened ? panelId : undefined}
        onClick={() => {
          setOpened(true);
          setOpen((was) => !was);
        }}
      >
        {ASK_LESS_TRIGGER}
      </button>
      {opened && askLess && (
        <div
          id={panelId}
          hidden={!open}
          role="group"
          aria-label={ASK_LESS_TRIGGER}
          className="bg-muted motion-safe:animate-in motion-safe:fade-in mt-1.5 space-y-3 rounded-md px-3 py-2.5 motion-safe:duration-150"
        >
          <p className="text-muted-foreground text-xs">{ASK_LESS_FIRST_LINE}</p>
          <Panel approval={approval} askLess={askLess} agent={agent} />
        </div>
      )}
    </div>
  );
}

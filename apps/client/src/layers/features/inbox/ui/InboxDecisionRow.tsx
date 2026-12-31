/**
 * One short row that asks a person something, and the same row once they
 * answered (spec `flow-multiproject` V1, V2, V8, V9; DOR-2517, DOR-2523).
 *
 * @module features/inbox/ui/InboxDecisionRow
 */
import type { ApprovalAnswerContext } from '@dorkos/shared/step-up';
import { RequestCode, ApprovalAnswerNote } from '@/layers/shared/ui';
import { isValidElement, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Info, ThumbsDown, ThumbsUp, type LucideIcon } from 'lucide-react';
import { Button, Textarea, TooltipProvider } from '@/layers/shared/ui';
import { cn } from '@/layers/shared/lib';
import { IconAction } from './IconAction';
import { InboxAnswerButtons } from './InboxAnswerButtons';
import { InboxDecisionOffer, type InboxDecisionOfferProps } from './InboxDecisionOffer';
import { InboxWordButton } from './InboxWordButton';

/**
 * What an answer callback hands back: nothing (it cannot fail), or whether it
 * went through. A field stays open, with the text in it, until it does.
 */
export type InboxAnswerSent = void | boolean | Promise<boolean>;

/** A yes-or-no answer drawn as 👎 and 👍, each labelled as its outcome. */
export interface InboxDecisionYesNo {
  kind: 'yes-no';
  /** What 👍 does, as an outcome: "Turn it on". */
  approveLabel: string;
  /** What 👎 does, as an outcome: "Not now". */
  rejectLabel: string;
  onApprove(): void;
  onReject(): void;
  /**
   * 👎 first asks for a short note ("What needs to change?") and sends it
   * with the answer. It never closes anything by itself.
   */
  rejectNote?: { onSubmit(note: string): InboxAnswerSent };
  /**
   * Draw the two answers as worded buttons under the body (yes filled, no
   * quiet) instead of 👍 and 👎, the way the Settings rows ask. ⓘ stays the
   * only icon.
   */
  words?: boolean;
}

/** One small text button, for an answer that is not yes or no ("Answer", "Reconnect"). */
export interface InboxDecisionWord {
  kind: 'word';
  label: string;
  onClick(): void;
  /**
   * What pressing it does, read as the button's description. Kept for screen
   * readers even when the words themselves sit in the ⓘ panel.
   */
  description?: string;
  /** The button opens an inline field instead, and sends what is typed. */
  input?: { placeholder: string; maxLength: number; onSubmit(text: string): InboxAnswerSent };
  /**
   * Draw it under the text, full width and 44px tall: the row’s one answer,
   * easy to hit on a phone. Not with `input`.
   */
  block?: boolean;
}

/** A question: chips, the agent's pick marked, and maybe a deadline and "Reply…". */
export interface InboxDecisionChoice {
  kind: 'choice';
  choices: { id: string; label: string }[];
  /** The agent's pick, marked "agent's pick", or null when there is none. */
  defaultChoiceId: string | null;
  /** "If you don't answer by 5pm, the agent picks “Keep it”.", or null for no deadline. */
  deadlineLine: string | null;
  /** Offer "Reply…" with free text. */
  allowReply: boolean;
  onChoose(id: string): void;
  onReply(text: string): InboxAnswerSent;
}

/** Props for {@link InboxDecisionRow}. */
export interface InboxDecisionRowProps {
  /** The mark in the row's icon tile: a house icon, or a drawn mark such as an agent's face. */
  icon: LucideIcon | React.ReactElement;
  /** A question or an outcome, never a command: "Turn on Flow?". */
  title: string;
  /**
   * The second line: what happens, why now, and what "no" means. Drawn in the
   * row's normal text colour and never cut below two lines. Optional only for
   * a history row, which has already been answered.
   */
  why?: ReactNode;
  /** The muted mono line: "flow plugin · dork-labs/marketplace", or the extension's name. */
  sourceLine?: string;
  /** The full list behind a source line cut short, shown on hover. */
  sourceTitle?: string;
  /**
   * A muted line under the why: timing ("since 09:14 · asked after 1h"), or a
   * short fact about what is asked ("Would give agents 3 tools and 1 skill").
   */
  meta?: string;
  /**
   * Lines read before the answer, drawn under `meta`: what an extension can
   * reach ("Runs separately from DorkOS.", "Can connect to: …"). Kept on the
   * row, never behind ⓘ, because a yes has to be given to what it lists.
   */
  details?: ReactNode;
  /** A line that needs the reader: "The agent couldn't go ahead. It needs you." */
  notice?: string;
  /**
   * A line about the last answer, drawn right above the worded yes-no buttons:
   * "Not confirmed, so nothing was allowed. Choose Allow to try again." (DOR-4909).
   */
  answerNotice?: string;
  /**
   * What follows the title on a history row, joined with " · ": the time, and
   * what happened or what can still be done.
   */
  trail?: ReactNode[];
  /** The ⓘ panel's content. With none, there is no ⓘ button. */
  more?: ReactNode;
  /**
   * The answers. Absent on a history row, which draws in its compact form with
   * no buttons.
   */
  actions?: InboxDecisionYesNo | InboxDecisionWord | InboxDecisionChoice;
  /** Which answer is in flight, so every button waits for it. */
  pending?: 'approve' | 'reject' | 'word' | 'choice' | null;
  /** What clicking the title does, when the item links somewhere. */
  onOpen?: () => void;
  /** A chat started about it: "Sorting 12 ideas… · Watch". */
  watch?: { label: string; onWatch(): void } | null;
  /** The one-time green "next time, on its own?" line under an answered row (V9). */
  followUp?: InboxDecisionOfferProps | null;
  /** Server-owned explanation for a remote yes. */
  answerContext?: ApprovalAnswerContext;
  /** Server-derived code for a pending remote grant. */
  requestCode?: string;
  /** A history row the person has not seen yet ("Tell me after"): draws the unread dot. */
  unread?: boolean;
  /**
   * What names this row's drafts (a note, a typed answer, a reply) so they
   * survive the row being drawn again, e.g. when the inbox regroups by project.
   */
  draftKey?: string;
  /** An id for the title's text, so a container can name itself after it. */
  titleId?: string;
}

/** Drafts typed into a row's fields, kept across a row being drawn again. */
const drafts = new Map<string, string>();

/**
 * A short text field inside the row with Send and Cancel: a "Needs changes"
 * note, a typed answer, or a question's "Reply…". Shows a counter once the
 * text is near its limit, and never sends more than the limit. It stays open,
 * with the text in it, until the answer goes through; a failure says so here.
 */
function InlineAnswer({
  label,
  placeholder,
  maxLength,
  busy,
  draftKey,
  onSend,
  onDone,
  onCancel,
}: {
  label: string;
  placeholder: string;
  maxLength: number;
  busy: boolean;
  draftKey: string | undefined;
  onSend: (text: string) => InboxAnswerSent;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(() => (draftKey ? (drafts.get(draftKey) ?? '') : ''));
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  // The field opens because the person just asked for it (👎, "Answer",
  // "Reply…"), so the cursor goes there.
  useEffect(() => {
    field.current?.focus();
  }, []);
  const trimmed = text.trim();
  const nearLimit = text.length >= maxLength * 0.8;

  const update = (next: string) => {
    const value = next.slice(0, maxLength);
    setText(value);
    setFailed(false);
    if (draftKey) drafts.set(draftKey, value);
  };
  const send = async () => {
    setSending(true);
    const ok = await Promise.resolve(onSend(trimmed));
    setSending(false);
    if (ok === false) {
      setFailed(true);
      field.current?.focus();
      return;
    }
    if (draftKey) drafts.delete(draftKey);
    onDone();
  };

  return (
    <div className="mt-1.5 flex flex-col gap-1.5" data-slot="inbox-decision-answer">
      <Textarea
        aria-label={label}
        placeholder={placeholder}
        value={text}
        maxLength={maxLength}
        rows={2}
        ref={field}
        aria-invalid={failed || undefined}
        onChange={(event) => update(event.target.value)}
        className="min-h-14 text-xs"
      />
      {failed && (
        <p role="alert" className="text-status-error-fg text-2xs">
          Couldn’t send. Try again.
        </p>
      )}
      <div className="flex items-center justify-end gap-1.5">
        {nearLimit && (
          <span className="text-muted-foreground text-2xs mr-auto tabular-nums">
            {text.length}/{maxLength}
          </span>
        )}
        <Button
          type="button"
          variant="ghost"
          size="xs"
          responsive={false}
          onClick={() => {
            // Cancel means "never mind": the draft goes with the field.
            if (draftKey) drafts.delete(draftKey);
            onCancel();
          }}
        >
          Cancel
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="xs"
          responsive={false}
          disabled={busy || sending || trimmed.length === 0}
          onClick={() => void send()}
        >
          Send
        </Button>
      </div>
    </div>
  );
}

/**
 * A decision in the inbox, in one short row.
 *
 * **Presentational.** It takes the words and the callbacks and owns only what
 * is open (ⓘ, a note field, "Reply…"), which is what lets a widget wire it to
 * any data it holds without this row importing another feature.
 *
 * **Three icon buttons, in this order: ⓘ, 👎, 👍.** Real icons from the house
 * set, each with its name as a tooltip and as its accessible name, and the two
 * answers named as outcomes ("Not now", "Turn it on") rather than as yes and
 * no (V8). A decision that is not yes or no draws one small word button; a
 * question draws its chips, the agent's pick marked, and its deadline line.
 *
 * **ⓘ grows the row in place.** It never opens a popover, on any screen: the
 * panel slides open below the row, ⓘ shows as pressed, and focus stays on it.
 *
 * **A history row is the same row, answered.** With no `actions` it draws
 * compactly — the title, then its `trail` — so the Activity list reads the
 * outcome in the words the question was asked in. A one-time follow-up offer
 * sits under it as a green line.
 *
 * @param props - The words, the answers and what is in flight.
 */
export function InboxDecisionRow({
  icon: Icon,
  title,
  why,
  sourceLine,
  sourceTitle,
  meta,
  details,
  notice,
  answerNotice,
  trail,
  more,
  actions,
  pending = null,
  onOpen,
  watch,
  followUp,
  requestCode,
  answerContext,
  unread = false,
  draftKey,
  titleId,
}: InboxDecisionRowProps) {
  const [expanded, setExpanded] = useState(false);
  const [answering, setAnswering] = useState<'note' | 'word' | 'reply' | null>(null);
  const rejectRef = useRef<HTMLButtonElement>(null);
  const wordRef = useRef<HTMLButtonElement>(null);
  const replyRef = useRef<HTMLButtonElement>(null);
  /** Close a field; on Cancel, focus goes back to the button that opened it. */
  const closeField = (returnFocus: boolean) => {
    const from = answering;
    setAnswering(null);
    if (!returnFocus) return;
    const target = from === 'note' ? rejectRef : from === 'word' ? wordRef : replyRef;
    setTimeout(() => target.current?.focus(), 0);
  };
  const panelId = useId();
  const reducedMotion = useReducedMotion();
  const busy = pending !== null;
  const history = actions === undefined;
  // Three 36px icons beside the text leave it too narrow on a phone, so there they go under it.
  const iconsBelow = actions?.kind === 'yes-no' && !actions.words;
  // Asks whether the field is drawn, not only wanted: a request can stop taking a note while open.
  const noteOpen =
    actions?.kind === 'yes-no' && answering === 'note' && actions.rejectNote !== undefined;
  const networkGrant = answerContext?.onNetwork === true && requestCode !== undefined;

  const titleText = onOpen ? (
    <button
      type="button"
      onClick={onOpen}
      className="hover:text-foreground focus-visible:ring-ring rounded-sm text-left outline-none hover:underline focus-visible:ring-2"
    >
      <bdi id={titleId}>{title}</bdi>
    </button>
  ) : (
    <bdi id={titleId}>{title}</bdi>
  );

  const watchLine = watch ? (
    <span className="text-muted-foreground">
      {watch.label} ·{' '}
      <button
        type="button"
        onClick={watch.onWatch}
        className="text-foreground underline underline-offset-2"
      >
        Watch
      </button>
    </span>
  ) : null;

  return (
    <div
      data-slot="inbox-decision-row"
      data-history={history ? 'true' : 'false'}
      data-unread={unread ? 'true' : undefined}
      className="min-w-0"
    >
      <div
        className={cn(
          'flex min-w-0 items-start gap-2.5 px-2',
          history ? 'py-1' : 'py-1.5',
          iconsBelow && 'max-md:flex-wrap max-md:gap-y-1.5',
          // Room for the note's Send and Cancel, whose tap areas reach down too.
          iconsBelow && noteOpen && 'max-md:gap-y-3'
        )}
      >
        <span
          aria-hidden
          className={cn(
            'bg-muted text-muted-foreground flex shrink-0 items-center justify-center rounded-md border',
            history ? 'size-[18px]' : 'size-7'
          )}
        >
          {isValidElement(Icon) ? Icon : <Icon className={history ? 'size-3' : 'size-4'} />}
        </span>
        <div className="min-w-0 flex-1">
          <p
            className={cn(
              'text-xs break-words',
              history ? 'text-foreground/90' : 'text-foreground text-control font-semibold',
              unread && 'text-foreground font-medium'
            )}
          >
            {unread && (
              <>
                <span
                  aria-hidden
                  className="bg-status-info mr-1.5 inline-block size-1.5 rounded-full align-middle"
                />
                <span className="sr-only">Unread. </span>
              </>
            )}
            {titleText}
            {trail?.map((part, index) => (
              <span key={index} className="text-muted-foreground font-normal">
                {' · '}
                {part}
              </span>
            ))}
          </p>
          {requestCode && <RequestCode code={requestCode} />}
          {why && (
            <p className="text-foreground mt-0.5 text-xs leading-snug break-words">
              <bdi>{why}</bdi>
            </p>
          )}
          {notice && (
            // A status line, so a notice that appears after an answer is read out.
            <p
              role="status"
              className="text-status-warning-fg mt-0.5 text-xs leading-snug font-medium"
            >
              {notice}
            </p>
          )}
          {meta && <p className="text-muted-foreground text-2xs mt-0.5">{meta}</p>}
          {details && <div className="mt-1">{details}</div>}
          {watchLine && <p className="text-2xs mt-0.5">{watchLine}</p>}
          {sourceLine && (
            <p
              className="text-muted-foreground text-2xs mt-0.5 truncate font-mono"
              title={sourceTitle ?? sourceLine}
            >
              {sourceLine}
            </p>
          )}
          {(actions?.kind === 'yes-no' || (actions && requestCode)) && (
            <ApprovalAnswerNote context={answerContext} />
          )}
          {actions?.kind === 'yes-no' && actions.words && (
            <InboxAnswerButtons
              canApprove={!networkGrant}
              approveLabel={actions.approveLabel}
              rejectLabel={actions.rejectLabel}
              onApprove={actions.onApprove}
              onReject={actions.rejectNote ? () => setAnswering('note') : actions.onReject}
              disabled={busy}
              rejectRef={rejectRef}
              {...(actions.rejectNote ? { rejectExpanded: answering === 'note' } : {})}
              {...(answerNotice ? { notice: answerNotice } : {})}
            />
          )}
          {actions?.kind === 'word' && actions.block && !networkGrant && (
            <InboxWordButton
              block
              reachesInfo={more !== undefined}
              label={actions.label}
              description={actions.description}
              buttonRef={wordRef}
              onClick={actions.onClick}
              disabled={busy}
              working={pending === 'word'}
            />
          )}
          {actions?.kind === 'choice' && !networkGrant && (
            <div className="mt-1.5" data-slot="inbox-decision-choices">
              <div className="flex flex-wrap gap-1.5 max-md:gap-2">
                {actions.choices.map((choice) => {
                  const pick = choice.id === actions.defaultChoiceId;
                  return (
                    <Button
                      key={choice.id}
                      type="button"
                      variant="secondary"
                      size="xs"
                      responsive={false}
                      disabled={busy}
                      onClick={() => actions.onChoose(choice.id)}
                      className={cn('rounded-full max-md:h-9', pick && 'border-foreground')}
                    >
                      <bdi>{choice.label}</bdi>
                      {pick && (
                        <span className="text-muted-foreground ml-1 font-normal">
                          · agent’s pick
                        </span>
                      )}
                    </Button>
                  );
                })}
                {actions.allowReply && answering !== 'reply' && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    responsive={false}
                    ref={replyRef}
                    disabled={busy}
                    onClick={() => setAnswering('reply')}
                    className="rounded-full max-md:h-9"
                  >
                    Reply…
                  </Button>
                )}
              </div>
              {actions.deadlineLine && (
                <p className="text-muted-foreground text-2xs mt-1">{actions.deadlineLine}</p>
              )}
              {answering === 'reply' && (
                <InlineAnswer
                  label="Your reply"
                  placeholder="Your reply"
                  maxLength={2000}
                  busy={busy}
                  draftKey={draftKey ? `${draftKey}:reply` : undefined}
                  onCancel={() => closeField(true)}
                  onDone={() => closeField(false)}
                  onSend={(text) => actions.onReply(text)}
                />
              )}
            </div>
          )}
          {actions?.kind === 'yes-no' && answering === 'note' && actions.rejectNote && (
            <InlineAnswer
              label="What needs to change?"
              placeholder="What needs to change?"
              maxLength={2000}
              busy={busy}
              draftKey={draftKey ? `${draftKey}:note` : undefined}
              onCancel={() => closeField(true)}
              onDone={() => closeField(false)}
              onSend={(note) => actions.rejectNote?.onSubmit(note)}
            />
          )}
          {actions?.kind === 'word' && answering === 'word' && actions.input && (
            <InlineAnswer
              label={actions.label}
              placeholder={actions.input.placeholder}
              maxLength={actions.input.maxLength}
              busy={busy}
              draftKey={draftKey ? `${draftKey}:word` : undefined}
              onCancel={() => closeField(true)}
              onDone={() => closeField(false)}
              onSend={(text) => actions.input?.onSubmit(text)}
            />
          )}
        </div>
        {actions && (
          <TooltipProvider>
            <div
              className={cn(
                'flex shrink-0 items-center gap-2 pt-0.5 md:gap-1',
                iconsBelow && 'max-md:basis-full max-md:justify-end'
              )}
            >
              {more !== undefined && (
                <IconAction
                  label="More about this"
                  icon={Info}
                  onClick={() => setExpanded((open) => !open)}
                  expanded={expanded}
                  controls={expanded ? panelId : undefined}
                />
              )}
              {actions.kind === 'yes-no' && !actions.words && (
                <>
                  <IconAction
                    label={actions.rejectLabel}
                    icon={ThumbsDown}
                    onClick={actions.rejectNote ? () => setAnswering('note') : actions.onReject}
                    expanded={actions.rejectNote ? answering === 'note' : undefined}
                    buttonRef={rejectRef}
                    disabled={busy}
                  />
                  {!networkGrant && (
                    <IconAction
                      label={actions.approveLabel}
                      icon={ThumbsUp}
                      onClick={actions.onApprove}
                      // Off while a "no" is being written, so nobody approves by mistake.
                      disabled={busy || noteOpen}
                    />
                  )}
                </>
              )}
              {actions.kind === 'word' && !actions.block && !networkGrant && (
                <InboxWordButton
                  label={actions.label}
                  description={actions.description}
                  buttonRef={wordRef}
                  onClick={actions.input ? () => setAnswering('word') : actions.onClick}
                  disabled={busy || answering === 'word'}
                  working={pending === 'word'}
                />
              )}
            </div>
          </TooltipProvider>
        )}
      </div>
      <AnimatePresence initial={false}>
        {expanded && more !== undefined && (
          <motion.div
            key="more"
            id={panelId}
            initial={reducedMotion ? false : { height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={
              reducedMotion
                ? { opacity: 0, transition: { duration: 0 } }
                : { height: 0, opacity: 0 }
            }
            transition={{ duration: reducedMotion ? 0 : 0.18, ease: 'easeOut' }}
            className="overflow-hidden"
          >
            <div className="bg-muted/60 text-muted-foreground mx-2 mb-1.5 space-y-1.5 rounded-md p-2.5 text-xs">
              {more}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      {followUp && <InboxDecisionOffer offer={followUp} />}
    </div>
  );
}

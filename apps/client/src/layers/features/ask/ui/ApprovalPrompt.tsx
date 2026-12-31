import { STEP_UP_REQUIRED_CODE } from '@dorkos/shared/step-up';
import { approvalRequestParts, canAllowRequest } from '@dorkos/shared/approval-request';
import {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useMemo,
  useImperativeHandle,
  useCallback,
} from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { Check, Lock, X, Shield, ShieldCheck } from 'lucide-react';
import { useTransport } from '@/layers/shared/model';
import { useOnNetwork, useConfig } from '@/layers/entities/config';
import { useSessionRunsElsewhere } from '@/layers/entities/session';
import type { AlwaysAllowBreadth, AlwaysAllowScope } from '@dorkos/shared/types';
import {
  STEP_UP_NOT_ALLOWED_MESSAGE,
  awayFromTheComputerSentence,
  cn,
  getToolLabel,
  getMcpServerBadge,
  parseMcpToolName,
} from '@/layers/shared/lib';
import {
  ApprovalAnswerNote,
  ApprovalRequest,
  ApprovalRequestBox,
  ApprovalRequestNotes,
  ApprovalRequestPath,
  ApprovalRequestText,
  Button,
  CompactResultRow,
  Kbd,
  RequestCode,
  TOUCH_TARGET_MIN_H,
} from '@/layers/shared/ui';
import { AskCard, WARN_AT_S, URGENT_AT_S } from './AskCard';
import { AlwaysAllowAdds, AlwaysAllowChoice } from './AlwaysAllowChoice';
import { DenyReasonField } from './DenyReasonField';
import { StartedByProgramLine } from './StartedByProgramLine';
import { ASK_PARKED_LABEL, formatCountdown } from '../lib/format-time-left';
import { alwaysAllowScopeLabel } from '../lib/always-allow-scope-label';
import { WRAPPING_ACTION_CLASS } from '../lib/wrapping-action';

/** Every answer button on the card: it wraps a long tool name rather than overflow (DOR-4247). */
const ACTION_CLASS = cn('transition-opacity duration-150', WRAPPING_ACTION_CLASS);

/** The Enter hints: a control on the card that has focus keeps Enter, so they hide in place. */
const ENTER_HINT_CLASS = 'ml-1.5 group-has-[:focus]/ask:invisible';

/** What a card on the network says in place of Always allow (DOR-2969). */
export const NETWORK_ALWAYS_ALLOW_LINE = 'Answer at your computer or over Remote Access.';

// --- Animation constants (module-scope to avoid per-render allocation) ---

/** The answered card's confirmation beat, before it compresses out of the way. */
const confirmTransition = { duration: 0.12, ease: 'easeOut' as const } as const;

/** Reduced motion gets the end state with no travel and no time. */
const instantTransition = { duration: 0 } as const;

interface ApprovalPromptProps {
  sessionId: string;
  toolCallId: string;
  toolName: string;
  input: string;
  /** Whether this is the active shortcut target */
  isActive?: boolean;
  /** Called after user approves or denies, to optimistically clear waiting state */
  onDecided?: () => void;
  /** React 19 ref-as-prop for imperative approve/deny control */
  ref?: React.Ref<ApprovalPromptHandle>;
  /** Server-provided approval timeout duration in milliseconds */
  timeoutMs?: number;
  /** Server timestamp (ms since epoch) when approval timer started — used for drift-free countdown */
  approvalStartedAt?: number;
  /**
   * Server-authoritative ms left before auto-deny, present only on recovery re-emit/pull.
   * When set, the deadline derives as `Date.now() + approvalRemainingMs` so a reconnect
   * resumes at the true offset instead of resetting from `approvalStartedAt + timeoutMs`.
   */
  approvalRemainingMs?: number;
  /**
   * True when the server already reports this prompt as PARKED: nobody answered
   * inside the budget, so `approvalRemainingMs` counts down to the four-hour
   * ceiling rather than to the ten-minute budget beside it. Read as a fact
   * rather than inferred, because inferring it is what drew "228:59 remaining"
   * on a card recovered mid-park.
   */
  approvalParked?: boolean;
  /** True when the runtime received the call's arguments. */
  approvalInputComplete?: boolean;
  /** SDK-provided short noun phrase for the tool action */
  approvalDisplayName?: string;
  /** SDK-provided human-readable subtitle */
  approvalDescription?: string;
  /** File path that triggered the permission request */
  approvalBlockedPath?: string;
  /** Why this permission request was triggered */
  approvalDecisionReason?: string;
  /** Whether "Always Allow" permission updates are available */
  approvalHasSuggestions?: boolean;
  /**
   * How far an accepted "Always Allow" reaches. Named ON the button, because
   * the grant is forwarded to the runtime verbatim and some of it writes
   * settings FILES — so one click here can outlive this conversation, and a
   * person is owed that sentence before they press it, not after (DOR-1462).
   *
   * Absent on a runtime that offers no suggestions and on cards recorded before
   * the field existed; the button then reads as it always did rather than
   * guessing at a promise nobody made.
   */
  approvalAlwaysAllowScope?: AlwaysAllowScope;
  /**
   * `server` when Always allow would cover every tool from this MCP server,
   * including ones it adds later: the card then asks which (DOR-4101).
   */
  approvalAlwaysAllowBreadth?: AlwaysAllowBreadth;
  /** What Always allow adds, one entry per change. */
  approvalAlwaysAllowAdds?: string[];
  /** Whether a program's key started this work: the card says so. */
  approvalStartedByProgram?: boolean;
  /** Display-only code from the server, matching the confirmation sheet. */
  approvalRequestCode?: string;
  /**
   * Whether this session's runtime can deliver a free-text deny reason to the
   * agent (`RuntimeCapabilities.permissionModes.denyReason`). Defaults to
   * `true` — most runtimes have the channel. `false` (OpenCode: its respond
   * endpoint takes no free text) hides "Add a reason" and the field itself,
   * rather than offering an affordance that would silently go nowhere
   * (DOR-825).
   */
  allowsDenyReason?: boolean;
  /**
   * The asking agent's name, when the host knows it. The title then names the
   * agent and the tool; without it the title names the tool only, never a
   * stand-in like "Your agent" (DOR-4117).
   */
  agentName?: string;
}

export interface ApprovalPromptHandle {
  approve: () => void;
  alwaysAllow: () => void;
  deny: () => void;
}

/**
 * Tool approval card rendered when the agent requests permission to use a tool.
 *
 * Supports imperative control via `ref` (approve/deny) for keyboard shortcut integration.
 * Shows a countdown timer when `timeoutMs` is provided: neutral, red only for its last 30 seconds.
 * Once that countdown runs out the card PARKS: the words say the agent is waiting, the bar
 * goes, and both answers stay live until the server withdraws the card (spec
 * `ask-parks-on-timeout`).
 */
export function ApprovalPrompt({
  sessionId,
  toolCallId,
  toolName,
  input,
  isActive = false,
  onDecided,
  ref,
  timeoutMs,
  approvalStartedAt,
  approvalRemainingMs,
  approvalParked,
  approvalInputComplete,
  approvalDisplayName,
  approvalDescription,
  approvalBlockedPath,
  approvalDecisionReason,
  approvalHasSuggestions,
  approvalAlwaysAllowScope,
  approvalAlwaysAllowBreadth,
  approvalAlwaysAllowAdds,
  approvalStartedByProgram,
  approvalRequestCode,
  allowsDenyReason = true,
  agentName,
}: ApprovalPromptProps) {
  const transport = useTransport();
  const reducedMotion = useReducedMotion();
  const badge = getMcpServerBadge(toolName);
  const rawLabel = getToolLabel(toolName, input);
  // Prefer SDK-provided display name, fall back to our own label
  const label = approvalDisplayName || rawLabel;
  // What one press of "Always Allow" would actually grant, in words.
  const scopeLabel = alwaysAllowScopeLabel(approvalAlwaysAllowScope);
  // From the network an answer is Allow once or Deny, never a standing yes: the
  // server refuses one (DOR-2969), so the card neither offers it nor answers
  // its shortcut, and says once where it lives instead.
  const onNetwork = useOnNetwork();
  // A run on another computer takes a one-time answer: nothing lasting crosses
  // to it, so the card offers no Always allow, by button or by shortcut.
  const elsewhere = useSessionRunsElsewhere(sessionId);
  // Offered only with the list of what it adds.
  const offersAlways =
    approvalHasSuggestions === true && !elsewhere && (approvalAlwaysAllowAdds?.length ?? 0) > 0;
  const answerContext = useConfig().data?.approvalAnswerContext;
  // A whole-server rule on offer: "Always allow…" asks which first (DOR-4101).
  const mcp = parseMcpToolName(toolName);
  const asksBreadth = approvalAlwaysAllowBreadth === 'server' && mcp !== null && !onNetwork;
  // The request as it will run, and the notes that came with it.
  const { request, notes } = useMemo(
    () =>
      approvalRequestParts({
        toolName,
        input,
        inputComplete: approvalInputComplete,
        description: approvalDescription,
        decisionReason: approvalDecisionReason,
      }),
    [toolName, input, approvalInputComplete, approvalDescription, approvalDecisionReason]
  );
  // Checked inside both yes handlers, so every button, key and handle is held to it.
  const allowable = canAllowRequest(request);
  // Who and what (DOR-4117): the agent and the tool when the name is known, else
  // the tool alone.
  // An MCP tool reads by the friendly names the badge and the choice use, both
  // parsed from its `mcp__<server>__<tool>` key, never from the tool's own text
  // (DOR-4247). Raw snake_case in a sentence read like a bug.
  const toolWord = mcp?.toolLabel ?? toolName;
  // A third-party server can name its tool `Bash`, so its title says where the
  // tool comes from, by the server's name in Connections rather than anything
  // the tool says about itself: the badge's own label. Built-ins keep the short title.
  const fromServer = badge !== null && mcp ? ` from ${badge}` : '';
  const headline = agentName
    ? `${agentName} wants to use ${toolWord}${fromServer}`
    : `Allow ${toolWord}${fromServer}?`;
  const [choosing, setChoosing] = useState(false);
  const [responding, setResponding] = useState(false);
  const [decided, setDecided] = useState<'approved' | 'denied' | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The optional "why". Held in a ref as well as state so the deny handler —
  // which the keyboard shortcut also calls through an imperative handle — reads
  // the current text without being rebuilt on every keystroke.
  const [reasonOpen, setReasonOpen] = useState(false);
  const [reason, setReason] = useState('');
  const reasonRef = useRef('');

  // The clock this card anchors its deadline to, read once when the card mounts
  // and again only when the inputs that DEFINE the deadline change. Reading the
  // clock while rendering would re-anchor a countdown already running, since a
  // render can run more than once for the same state.
  const [anchor, setAnchor] = useState(() => Date.now());
  const anchored = useRef(false);
  useLayoutEffect(() => {
    if (!anchored.current) {
      // The mount's anchor is the `useState` initializer above.
      anchored.current = true;
      return;
    }
    setAnchor(Date.now());
  }, [timeoutMs, approvalStartedAt, approvalRemainingMs]);

  // What the interval below has counted down to, stamped with the deadline it
  // was counting to. The first value is derived rather than set from the effect,
  // so the card never paints a blank clock for a frame.
  const [tick, setTick] = useState<{ expiresAt: number; seconds: number } | null>(null);

  // ONE deadline for the whole card — the ticking text and the draining bar
  // both read it, so they cannot disagree. Priority:
  //   1. Recovery offset — `Date.now() + approvalRemainingMs` (server-authoritative
  //      remaining time on reconnect, so the countdown resumes without resetting).
  //   2. Drift-free start — `approvalStartedAt + timeoutMs` (live foreground turn).
  //   3. Local fallback — `Date.now() + timeoutMs`.
  //
  // Recomputed only when its inputs change, never per tick: the bar's anchor is
  // derived from it, and re-writing an animation's delay mid-flight restarts it.
  const deadline = useMemo(() => {
    // A parked prompt has no deadline left to draw: its remainder belongs to the
    // ceiling, not to the countdown, and the card says the agent is waiting.
    if (!timeoutMs || approvalParked === true) return null;
    const expiresAt =
      approvalRemainingMs !== undefined
        ? anchor + approvalRemainingMs
        : approvalStartedAt
          ? approvalStartedAt + timeoutMs
          : anchor + timeoutMs;
    // How much of the budget is already gone. The bar is a CSS animation over
    // the FULL budget, so a card mounted mid-wait — a reload, a second window,
    // a card scrolled back into view — has to seek the animation forward by
    // this much or it draws a nearly-full bar over an ask with a minute left.
    const elapsedMs = Math.min(timeoutMs, Math.max(0, timeoutMs - (expiresAt - anchor)));
    return { expiresAt, elapsedMs };
  }, [anchor, timeoutMs, approvalStartedAt, approvalRemainingMs, approvalParked]);

  // The countdown itself: derived from the deadline, and re-derived every second
  // by the interval below. A tick stamped with a different deadline is stale, so
  // a re-anchored card falls straight back to the derived value.
  const secondsRemaining =
    decided || !timeoutMs || !deadline
      ? null
      : tick !== null && tick.expiresAt === deadline.expiresAt
        ? tick.seconds
        : Math.max(0, Math.ceil((deadline.expiresAt - anchor) / 1000));

  useEffect(() => {
    if (decided || !timeoutMs || !deadline) return;
    const { expiresAt } = deadline;

    const interval = setInterval(() => {
      const remaining = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
      setTick({ expiresAt, seconds: remaining });

      if (remaining <= 0) {
        clearInterval(interval);
      }
    }, 1000);

    return () => clearInterval(interval);
  }, [timeoutMs, deadline, decided]);

  // Parked: the agent is holding the tool call and waiting, either because the
  // server already said so or because this card's own countdown ran out.
  const parked = approvalParked === true || secondsRemaining === 0;

  // A countdown that reaches zero is a WAIT, not a death. The agent holds the
  // tool call until somebody answers or its four-hour ceiling fires, and only
  // then does the server withdraw the card and write the receipt (spec
  // `ask-parks-on-timeout`). So this card keeps its Approve and Deny, and says
  // it is waiting where the clock was. Deciding for the agent here is what made
  // the transcript claim a refusal nobody gave.

  // Screen reader announcements at threshold crossings. An answered card has
  // nothing left to warn about, so the region empties the moment it settles —
  // which also keeps it empty at rest, the state a live region has to be in for
  // its next change to be heard as news.
  //
  // Written as BANDS rather than exact seconds, which is what makes the sentence
  // persist between crossings the way the latched state it replaces did: a
  // region that emptied itself a second after speaking would leave a reader who
  // asked to re-read it with nothing there. Bands also survive a skipped second
  // — a backgrounded tab that jumps 121 → 119 still gets the warning, where an
  // exact match got silence.
  //
  // All three sentences speak in one voice: plain, an actor, no "tool approval"
  // (a phrase the visible card never uses) and no telegraphic "Urgent:"
  // (DOR-1756 finding 10.5). A screen-reader user used to get the LEAST plain
  // sentence at the moment they had the most time to act.
  const announcement =
    decided || secondsRemaining === null
      ? ''
      : secondsRemaining <= 0
        ? 'Nobody answered. The agent is waiting for you.'
        : secondsRemaining <= URGENT_AT_S
          ? 'One minute left to answer.'
          : secondsRemaining <= WARN_AT_S
            ? 'Two minutes left to answer.'
            : '';

  // NOTE: the RESOLUTION is deliberately not announced from here. Answering
  // resolves the interaction, which clears the input zone and unmounts this
  // component, so anything written to a region it owns is removed in the same
  // commit and never read. That announcement lives with the transcript, which
  // outlives the card — `model/stream/use-approval-announcer`.

  const sendYes = useCallback(
    async (...always: [] | [AlwaysAllowBreadth | true]) => {
      if (!allowable || responding || decided) return;
      setResponding(true);
      setError(null);
      try {
        await transport.approveTool(sessionId, toolCallId, ...always);
        setDecided('approved');
        onDecided?.();
      } catch (err) {
        const code = (err as { code?: string }).code;
        // "Confirm it's you" closed unconfirmed: say so, or the card reads as if
        // the yes is still on its way (DOR-4909).
        if (code === STEP_UP_REQUIRED_CODE) {
          setError(STEP_UP_NOT_ALLOWED_MESSAGE);
          return;
        }
        if (code === 'already_resolved') {
          setDecided('approved');
          onDecided?.();
        } else {
          console.error('Approval failed:', err);
          setError(awayFromTheComputerSentence(err) ?? 'Couldn’t send your answer. Try again.');
        }
      } finally {
        setResponding(false);
      }
    },
    [allowable, responding, decided, transport, sessionId, toolCallId, onDecided]
  );
  const handleApprove = useCallback(() => sendYes(), [sendYes]);

  const handleAlwaysAllow = useCallback(
    async (breadth?: AlwaysAllowBreadth) => {
      if (!allowable || !offersAlways || responding || decided) return;
      if (asksBreadth && breadth === undefined) setChoosing(true);
      else await sendYes(breadth ?? true);
    },
    [allowable, offersAlways, responding, decided, asksBreadth, sendYes]
  );

  // Sending switches the card's controls off, so they lose focus. A refusal that didn't go through
  // puts it back, so Enter tries the refusal again.
  const refusedFrom = useRef<Element | null>(null);
  useEffect(() => {
    if (responding) return;
    const from = refusedFrom.current;
    if (from instanceof HTMLElement && document.activeElement === document.body) from.focus();
    refusedFrom.current = null;
  }, [responding]);

  const handleDeny = useCallback(async () => {
    if (responding || decided) return;
    refusedFrom.current = document.activeElement;
    setResponding(true);
    setError(null);
    try {
      // Whatever is in the field rides along, including from the Esc shortcut —
      // a person who typed a reason and then hit Esc still meant to send it.
      await transport.denyTool(sessionId, toolCallId, reasonRef.current.trim() || undefined);
      setDecided('denied');
      onDecided?.();
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === STEP_UP_REQUIRED_CODE) return;
      if (code === 'already_resolved') {
        setDecided('denied');
        onDecided?.();
      } else {
        console.error('Deny failed:', err);
        setError(awayFromTheComputerSentence(err) ?? 'Couldn’t send your answer. Try again.');
      }
    } finally {
      setResponding(false);
    }
  }, [responding, decided, transport, sessionId, toolCallId, onDecided]);

  useImperativeHandle(
    ref,
    () => ({
      approve() {
        if (!onNetwork && !choosing) handleApprove();
      },
      alwaysAllow() {
        if (!onNetwork && !choosing) handleAlwaysAllow();
      },
      deny() {
        // The open "Always allow" step hides these buttons, so Escape only closes it.
        if (choosing) setChoosing(false);
        else handleDeny();
      },
    }),
    [handleApprove, handleAlwaysAllow, handleDeny, onNetwork, choosing]
  );

  /**
   * The countdown-phase warnings. Rendered OUTSIDE the decided/undecided branch
   * so the region is one continuous node for as long as the card exists —
   * inside the branch, a warning issued as the card settles was written to a
   * node React removed in the same paint.
   */
  const liveRegion = (
    <span role="status" aria-live="assertive" aria-atomic="true" className="sr-only">
      {announcement}
    </span>
  );

  if (decided) {
    const isApproved = decided === 'approved';
    return (
      <>
        <motion.div
          // The card confirms and compresses; the record of this answer is the
          // receipt line that rises into the transcript, not this row.
          initial={reducedMotion ? false : { opacity: 0, scaleY: 0.9 }}
          animate={{ opacity: 1, scaleY: 1 }}
          transition={reducedMotion ? instantTransition : confirmTransition}
          style={{ originY: 0 }}
        >
          <CompactResultRow
            data-testid="tool-approval-decided"
            data-decision={decided}
            icon={
              isApproved ? (
                <Check className="text-status-success size-(--size-icon-sm) shrink-0" />
              ) : (
                <X className="text-status-error size-(--size-icon-sm) shrink-0" />
              )
            }
            label={<span className="text-3xs font-mono">{label}</span>}
            trailing={
              <span
                className={cn(
                  'text-2xs rounded-full px-1.5 py-0.5 font-medium',
                  isApproved
                    ? 'bg-status-success-bg text-status-success-fg'
                    : 'bg-status-error-bg text-status-error-fg'
                )}
              >
                {isApproved ? 'Allowed' : 'Not allowed'}
              </span>
            }
          />
        </motion.div>
        {liveRegion}
      </>
    );
  }

  return (
    <>
      <AskCard.Root
        isActive={isActive}
        isResolved={!!decided}
        // `A` allows and `D` denies, and ONLY while focus is inside this card.
        // ADDITIVE to the shipped keyboard model, not a replacement: the active
        // card in the input zone still answers to bare Enter and Esc through
        // `useInteractiveShortcuts`, and those are the keys the hints below
        // advertise because those are the ones that work without focusing the
        // card first. See {@link AskCardRoot} for why the letters are card-local.
        onAllow={!allowable || onNetwork || choosing ? undefined : handleApprove}
        onDeny={handleDeny}
        className="group/ask my-1"
        data-testid="tool-approval"
      >
        <div className="mb-2 flex items-center gap-2">
          {/* Neutral on every routine ask: red on each card teaches people to
              ignore red (DOR-4117). The countdown keeps red for its last seconds. */}
          {/* shrink-0: a title that wraps on a phone squeezed the shield to a dot (DOR-4247). */}
          <Shield className="text-muted-foreground size-(--size-icon-md) shrink-0" />
          {/* Wraps rather than truncates: a long server name is the part that matters. */}
          <AskCard.Headline className="min-w-0 font-semibold break-words">
            <ApprovalRequestText text={headline} />
          </AskCard.Headline>
        </div>

        {/* The request leads; the notes that came with it sit below, with a label. */}
        <div className="mb-2 space-y-1.5">
          {allowable ? (
            <ApprovalRequestBox label="Request">
              <ApprovalRequest request={request} />
            </ApprovalRequestBox>
          ) : (
            <ApprovalRequest request={request} refuse={onNetwork ? 'Deny' : "Don't allow"} />
          )}
          <ApprovalRequestPath request={request} path={approvalBlockedPath} />
          <ApprovalRequestNotes notes={notes} />
          {approvalStartedByProgram && <StartedByProgramLine />}
        </div>

        {/* The draining bar and the words beside it. The bar is decoration and
            says so; the accessible countdown is the text, which is why the text
            is present from the start rather than fading in at two minutes — a
            reader who cannot see the bar had nothing until then. */}
        {(timeoutMs || parked) && !decided && (
          <div className="mb-2">
            <AskCard.Countdown
              // Parked either way it can be known — the server said so on a card
              // recovered mid-park, or this card's own clock ran out while
              // somebody watched. Both read identically: no bar, and the words
              // say the agent is waiting rather than counting anything down.
              secondsLeft={parked ? null : secondsRemaining}
              {...(parked ? {} : { timeoutMs })}
              elapsedMs={deadline?.elapsedMs ?? 0}
              label={
                parked
                  ? ASK_PARKED_LABEL
                  : secondsRemaining === null
                    ? ''
                    : `${formatCountdown(secondsRemaining)} remaining`
              }
            />
          </div>
        )}

        {answerContext?.answerNeedsStepUp && approvalRequestCode && (
          <RequestCode code={approvalRequestCode} />
        )}
        {/* A one-time Allow goes straight through; only the standing rule asks. */}
        <ApprovalAnswerNote
          context={answerContext}
          confirms={offersAlways && allowable ? 'Always allow asks you to confirm it’s you.' : null}
        />
        {/* A cancelled "Confirm it's you" is a choice, said calmly (DOR-4909). */}
        {error &&
          (error === STEP_UP_NOT_ALLOWED_MESSAGE ? (
            <p role="status" className="text-status-warning-fg text-2xs mb-2 font-medium">
              {error}
            </p>
          ) : (
            <p className="text-status-error text-2xs mb-2">{error}</p>
          ))}
        {/* What the standing yes adds, in full. With a choice to make, the choice lists it. */}
        {offersAlways && allowable && !onNetwork && !asksBreadth && approvalAlwaysAllowAdds && (
          <AlwaysAllowAdds adds={approvalAlwaysAllowAdds} className="mb-2" />
        )}
        {choosing && mcp && (
          <AlwaysAllowChoice
            toolLabel={mcp.toolLabel}
            serverLabel={mcp.serverLabel}
            scopeLabel={scopeLabel}
            agentLabel={agentName}
            adds={approvalAlwaysAllowAdds}
            disabled={responding}
            onConfirm={(breadth) => void handleAlwaysAllow(breadth)}
            onBack={() => setChoosing(false)}
          />
        )}
        {/* The optional "why". Hidden until asked for, so the fast path — read
            the command, allow or deny — is untouched; revealed, it is one line
            and the agent gets it with the refusal. Withheld entirely on a
            runtime with no channel for one (DOR-825) — the field would
            otherwise take a person's words and deliver them nowhere. */}
        {allowsDenyReason && !onNetwork && reasonOpen && !choosing && (
          <DenyReasonField
            value={reason}
            disabled={responding}
            onChange={(next) => {
              setReason(next);
              reasonRef.current = next;
            }}
            onSend={() => void handleDeny()}
          />
        )}
        <AskCard.Actions className={cn(choosing && 'hidden')}>
          {allowable && !onNetwork && (
            <Button
              size="sm"
              variant="primary"
              onClick={handleApprove}
              disabled={responding}
              className={ACTION_CLASS}
            >
              <Check className="size-(--size-icon-xs)" /> Allow
              {isActive && <Kbd className={ENTER_HINT_CLASS}>Enter</Kbd>}
            </Button>
          )}
          {offersAlways && allowable && !onNetwork && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void handleAlwaysAllow()}
              disabled={responding}
              // Spelled out rather than assembled from the children, and this
              // is the one button on the card that gets an explicit name. The
              // reach is half of what pressing it does, so what a screen reader
              // says has to be a whole sentence and the same one in every
              // browser — engines disagree about whether a space falls between
              // an inline child's text and the text before it, which is enough
              // to turn this into "Always Allow· this project". The keyboard
              // hint is left out on purpose: it is a visual affordance, not
              // part of the grant.
              aria-label={
                asksBreadth
                  ? 'Always allow…'
                  : scopeLabel === undefined
                    ? 'Always allow'
                    : `Always allow, ${scopeLabel}`
              }
              className={ACTION_CLASS}
            >
              <ShieldCheck className="size-(--size-icon-xs)" />{' '}
              {asksBreadth ? 'Always allow…' : 'Always allow'}
              {/* The reach, ON the button rather than under it: this grant can
                  outlive the conversation, because a settings file the runtime
                  writes is read by every future session (DOR-1462). Absent when
                  the server named no scope, and moved to the choice's legend
                  when the card asks which tools first (DOR-4101). */}
              {scopeLabel !== undefined && !asksBreadth && (
                <span className="text-2xs opacity-70">{`· ${scopeLabel}`}</span>
              )}
              {isActive && <Kbd className={ENTER_HINT_CLASS}>Shift+Enter</Kbd>}
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            onClick={handleDeny}
            disabled={responding}
            className={ACTION_CLASS}
          >
            <X className="size-(--size-icon-xs)" /> {onNetwork ? 'Deny' : 'Don’t allow'}
            {isActive && <Kbd className="ml-1.5">Esc</Kbd>}
          </Button>
          {allowsDenyReason && !onNetwork && !reasonOpen && (
            <button
              type="button"
              onClick={() => setReasonOpen(true)}
              disabled={responding}
              className={cn(
                TOUCH_TARGET_MIN_H,
                'text-muted-foreground hover:text-foreground text-2xs rounded px-1 underline md:min-h-6',
                'focus-visible:ring-ring underline-offset-2 focus-visible:ring-2',
                'focus-visible:outline-none disabled:opacity-50'
              )}
            >
              Add a reason
            </button>
          )}
        </AskCard.Actions>
        {onNetwork && (
          <p
            data-slot="approval-network-line"
            className="text-muted-foreground text-2xs flex items-center gap-1"
          >
            <Lock className="size-3" aria-hidden /> {NETWORK_ALWAYS_ALLOW_LINE}
          </p>
        )}
      </AskCard.Root>
      {liveRegion}
    </>
  );
}

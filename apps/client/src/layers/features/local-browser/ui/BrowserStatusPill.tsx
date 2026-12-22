import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import {
  ArrowUpRight,
  Clock,
  Hand,
  MousePointer2,
  Pause,
  User,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@/layers/shared/lib';
import {
  Button,
  ResponsivePopover,
  ResponsivePopoverContent,
  ResponsivePopoverTitle,
  ResponsivePopoverTrigger,
  STATUS_DOT_PULSE,
  chipVariants,
} from '@/layers/shared/ui';
import type { BrowserPillState, BrowserStatusPillActions } from '../model/browser-pill-state';

/** Props for {@link BrowserStatusPill}. */
interface BrowserStatusPillProps extends BrowserStatusPillActions {
  /** The pill's state. */
  state: BrowserPillState;
  /** The agent's name, or null when the chat has none to show. */
  agentName: string | null;
  /** Whether a browser action is running, which holds every button. */
  busy?: boolean;
  /** "Now", for how long ago an agent asked. Tests pass it; the app reads the clock on open. */
  now?: number;
}

/** One state's look and words. */
interface PillCopy {
  icon: LucideIcon;
  /** The pill's own word, 14 characters at most. */
  label: string;
  /** The sheet's title on a phone, when it says more than the label. */
  title?: string;
  /** The popover's lines; the first is the pill's accessible name too. */
  lines: string[];
  /** What the hidden status region says, in the words the panel always used. */
  status: string;
}

/**
 * A short, honest "how long ago" for the asking agent's request.
 *
 * @param askedAt - When the agent asked.
 * @param now - The current time.
 * @internal Exported for testing.
 */
export function askedAgo(askedAt: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(askedAt)) / 60_000));
  if (minutes < 1) return 'Asked just now.';
  if (minutes < 60) return `Asked ${minutes} minute${minutes === 1 ? '' : 's'} ago.`;
  const hours = Math.floor(minutes / 60);
  return `Asked ${hours} hour${hours === 1 ? '' : 's'} ago.`;
}

/**
 * The pill's tap area on a phone: the chip's own hit area (44 tall) made at least
 * 44 wide, centred on it. `100%` is the chip's width, so a chip already 44 or
 * wider keeps its own edges. Same modifiers as the chip's hit area, so it
 * replaces that `inset-x-0` when merged.
 *
 * It never reaches a neighbour: the chip sits centred in a slot at least 44 wide
 * in the row's own layout ({@link PILL_SLOT}), so this fills that slot exactly.
 */
const PILL_PHONE_HIT_WIDTH = 'max-md:after:inset-x-[min(0px,calc((100%_-_2.75rem)/2))]';

/**
 * The pill's place in the row: on a phone at least 44 wide, with the drawn chip
 * centred in it, so the ⋯ beside it starts where the pill's tap area ends (spec
 * §12: the chip may look smaller than its 44 × 44 target).
 */
const PILL_SLOT = 'flex shrink-0 justify-center max-md:min-w-11';

/**
 * Below this many pixels of chrome, Your turn shows only its icon: the same
 * number as its `@max-[359px]/browser-chrome` classes, which hide the words.
 */
const YOUR_TURN_WORDS_MIN_PX = 360;

/** What Your turn's name starts with while its words show (WCAG 2.5.3, label in name). */
const YOUR_TURN_NAME_PREFIX = 'Your turn: ';

/**
 * Whether the browser chrome around `ref` is at least `min` pixels wide, kept
 * current as the panel resizes. An accessible name can't follow a container
 * query, so the name reads the same width the query does. No chrome, or no
 * layout yet (a width of 0), counts as wide.
 */
function useChromeAtLeast(ref: RefObject<HTMLElement | null>, min: number): boolean {
  const [wide, setWide] = useState(true);
  useLayoutEffect(() => {
    const chrome = ref.current?.closest('[data-slot="browser-chrome"]');
    if (!chrome) return;
    const read = () => {
      const width = chrome.getBoundingClientRect().width;
      setWide(width === 0 || width >= min);
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(chrome);
    return () => observer.disconnect();
  }, [ref, min]);
  return wide;
}

/** Words the pill says on its own, which an agent's name must not pass for. */
const PILL_WORDS = new Set([
  'agent',
  'the agent',
  'paused',
  'your turn',
  'you',
  'handed back',
  'only you',
  'in another chat',
  'waiting',
]);

/**
 * The agent's name as the pill shows it, or null when there is none. Agents pick
 * their own names, so one that reads as the pill's own words ("You", "Your turn")
 * is put in quotes, and never passes for a state.
 *
 * @param agentName - The agent's name, or null.
 */
function pillAgentName(agentName: string | null): string | null {
  const name = agentName?.trim();
  if (!name) return null;
  return PILL_WORDS.has(name.toLowerCase()) ? `“${name}”` : name;
}

/**
 * Each state's icon, label, popover lines and status words (spec §4).
 *
 * @param state - The pill's state.
 * @param agentName - The agent's name, or null.
 * @param now - The current time, for P3's "Asked … ago".
 * @internal Exported for testing.
 */
export function browserPillCopy(
  state: BrowserPillState,
  agentName: string | null,
  now: number
): PillCopy {
  const named = pillAgentName(agentName);
  const agent = named ?? 'The agent';
  const using = [
    `${agent} is using this page.`,
    `${agent} stays on this page. Other windows are yours.`,
  ];
  switch (state.kind) {
    case 'driving':
      return { icon: Hand, label: named ?? 'Agent', lines: using, status: 'Connected' };
    case 'paused':
      return {
        icon: Pause,
        label: 'Paused',
        lines: [
          `${agent} won’t start anything new. It can still see this page.`,
          'An action already started may finish.',
        ],
        status: 'Agent paused',
      };
    case 'your-turn':
      return {
        icon: Hand,
        label: 'Your turn',
        lines: [
          // The site is the host DorkOS read from the page, never words the agent chose.
          state.reason === 'password'
            ? `${agent} needs you to sign in to ${state.site}.`
            : `${agent} needs you to finish a step on ${state.site}.`,
          askedAgo(state.askedAt, now),
          'It can’t see this page until you hand it back.',
        ],
        status: 'Waiting for you',
      };
    case 'you':
      return {
        icon: MousePointer2,
        label: 'You',
        lines: [`${agent} can’t see or use this page until you hand it back.`],
        status: `You have the page. ${agent} can’t see it until you hand it back.`,
      };
    case 'handed-back':
      return { icon: Hand, label: 'Handed back', lines: using, status: `Handed back to ${agent}.` };
    case 'only-you':
      return {
        icon: User,
        label: 'Only you',
        lines: ['Only you can use this page. Open it from an agent chat to share it.'],
        status: 'Only you can use this page.',
      };
    case 'elsewhere':
      return {
        icon: ArrowUpRight,
        label: 'In another chat',
        lines: ['This page is in another chat.'],
        status: 'This page is in another chat.',
      };
    case 'paused-sign-in':
      return {
        icon: Pause,
        label: 'Paused',
        lines: [`Paused while you sign in for another chat. ${agent} can still read this page.`],
        status: 'Agent paused',
      };
    case 'waiting':
      return {
        icon: Clock,
        label: 'Waiting',
        title: 'Waiting for a page',
        lines: [`${agent} hasn’t opened a page yet. It shows here when it does.`],
        status: 'Waiting for a page',
      };
  }
}

/**
 * The browser chrome's status pill: who has the page right now, and the agent
 * controls (Take over, Pause, Resume, Hand back) in its popover, which becomes a
 * bottom sheet on a phone. Its width is reserved, so the address field beside it
 * never moves when the state changes. Below 480px of chrome it shows its icon
 * alone, except "Your turn", the one orange pill, which always says it.
 *
 * A hidden status region keeps saying the panel's status words, so a change that
 * arrives on its own is announced without moving focus.
 */
export function BrowserStatusPill({
  state,
  agentName,
  busy = false,
  now,
  ...actions
}: BrowserStatusPillProps) {
  const [open, setOpen] = useState(false);
  // Read when the popover opens: "Asked … ago" only shows inside it.
  const [openedAt, setOpenedAt] = useState(0);
  const onOpenChange = (next: boolean) => {
    if (next) setOpenedAt(Date.now());
    setOpen(next);
  };
  const copy = browserPillCopy(state, agentName, now ?? openedAt);
  const yourTurn = state.kind === 'your-turn';
  const slot = useRef<HTMLSpanElement>(null);
  const showsYourTurnWords = useChromeAtLeast(slot, YOUR_TURN_WORDS_MIN_PX);
  // A fixed prefix of DorkOS's own words; the sentence keeps the host the page reported.
  const name =
    yourTurn && showsYourTurnWords ? `${YOUR_TURN_NAME_PREFIX}${copy.lines[0]}` : copy.lines[0];
  const agent = pillAgentName(agentName) ?? 'the agent';
  const run = (action: (() => void) | undefined) =>
    action &&
    (() => {
      setOpen(false);
      action();
    });
  const buttons = pillButtons(state, agent, actions);
  return (
    <>
      <span role="status" className="sr-only">
        {copy.status}
      </span>
      <span ref={slot} data-slot="browser-status-pill-slot" className={PILL_SLOT}>
        <ResponsivePopover open={open} onOpenChange={onOpenChange}>
          <ResponsivePopoverTrigger asChild>
            <button
              type="button"
              data-slot="browser-status-pill"
              data-state-kind={state.kind}
              aria-label={name}
              // Your turn can go icon-only on a narrow row; a pointer still gets its
              // words. A native hint draws above the page, so it never blanks it (DOR-4438).
              title={yourTurn ? copy.label : undefined}
              className={cn(
                chipVariants({ size: 'sm' }),
                // Reserved: the address field never moves when the words change.
                'w-32 justify-start',
                !yourTurn && '@max-[479px]/browser-chrome:w-auto @max-[479px]/browser-chrome:px-2',
                // On a phone the tap area is never under 44 wide, whatever the drawn
                // chip's width: an icon-only chip's grows to each side (spec §12).
                PILL_PHONE_HIT_WIDTH,
                // On a phone, Your turn is as wide as its words, never cut; the field
                // gives up the room. (The chip never shrinks: `shrink-0` is its own.)
                yourTurn && 'max-md:w-auto',
                // Below 360px of chrome its words would squeeze the field under its
                // floor, so Your turn goes icon-only too, in the same tone (DOR-4436).
                yourTurn && '@max-[359px]/browser-chrome:w-auto @max-[359px]/browser-chrome:px-2',
                // Orange means "this is about you": only Your turn wears it.
                yourTurn && 'bg-brand/15 text-foreground hover:bg-brand/25'
              )}
            >
              <copy.icon aria-hidden className={cn(yourTurn && 'text-brand')} />
              {state.kind === 'driving' && (
                <span
                  aria-hidden
                  data-slot="browser-status-pill-live"
                  className={cn(
                    'bg-status-success size-1.5 shrink-0 rounded-full',
                    STATUS_DOT_PULSE
                  )}
                />
              )}
              <span
                data-slot="browser-status-pill-label"
                className={cn(
                  'min-w-0 truncate',
                  !yourTurn && '@max-[479px]/browser-chrome:sr-only',
                  yourTurn &&
                    '@max-[359px]/browser-chrome:sr-only max-md:@min-[360px]/browser-chrome:min-w-max'
                )}
              >
                {copy.label}
              </span>
            </button>
          </ResponsivePopoverTrigger>
          <ResponsivePopoverContent align="end" className="w-72 space-y-3 p-3 text-sm">
            {/* The sheet's body already has its inset, so the title takes none of its own. */}
            <ResponsivePopoverTitle headerClassName="px-0">
              {copy.title ?? copy.label}
            </ResponsivePopoverTitle>
            <div className="space-y-1">
              {copy.lines.map((line, index) => (
                <p key={line} className={cn(index > 0 && 'text-muted-foreground')}>
                  {line}
                </p>
              ))}
            </div>
            {buttons.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {buttons.map((button, index) => (
                  <Button
                    key={button.label}
                    size="sm"
                    variant={index === 0 ? 'primary' : 'secondary'}
                    disabled={busy}
                    onClick={run(button.action)}
                  >
                    {button.label}
                  </Button>
                ))}
              </div>
            )}
          </ResponsivePopoverContent>
        </ResponsivePopover>
      </span>
    </>
  );
}

/** The popover's buttons for a state, primary first; a state without a handler drops it. */
function pillButtons(
  state: BrowserPillState,
  agent: string,
  actions: BrowserStatusPillActions
): { label: string; action: () => void }[] {
  const all: { label: string; action?: () => void }[] =
    state.kind === 'driving' || state.kind === 'handed-back'
      ? [
          { label: 'Take over', action: actions.onTakeOver },
          { label: 'Pause agent', action: actions.onPause },
        ]
      : state.kind === 'paused'
        ? [
            { label: 'Resume agent', action: actions.onResume },
            { label: 'Take over', action: actions.onTakeOver },
          ]
        : state.kind === 'your-turn'
          ? [
              { label: `Hand back to ${agent}`, action: actions.onHandBack },
              { label: 'See the request', action: actions.onSeeRequest },
            ]
          : state.kind === 'you'
            ? [{ label: `Hand back to ${agent}`, action: actions.onHandBack }]
            : state.kind === 'paused-sign-in'
              ? [{ label: 'Show the sign-in', action: actions.onShowSignIn }]
              : [];
  return all.filter((button): button is { label: string; action: () => void } => !!button.action);
}

/**
 * The identity row of a runtime card — who this runtime is, whether it can be
 * used, and whether it is the one new conversations start on.
 *
 * Private to {@link RuntimeCardView}; it exists so the card file stays one
 * readable screen rather than one long one. Presentational, like everything else
 * under `runtimes/`: it is told all four of those answers and reports clicks.
 *
 * @module features/settings/ui/runtimes/RuntimeCardHeader
 */
import type { ReactNode } from 'react';
import { Check, ChevronDown, CircleAlert } from 'lucide-react';
import { cn } from '@/layers/shared/lib';
import { Badge, TOUCH_HIT_AREA } from '@/layers/shared/ui';
import { getRuntimeDescriptor } from '@/layers/entities/runtime';

/**
 * The quiet way back into a connected runtime's sign-in.
 *
 * `Ready` is a fingerprint check — it cannot see a stale key or an expired host
 * login — so a connected runtime keeps a small way to redo it. The card is told
 * WHICH flow can reopen; the word for it is a rendering decision and lives here,
 * so the two runtimes that reconnect and the one that re-picks a provider stay
 * spelled the same way everywhere.
 */
export interface RuntimeCardReconnect {
  /** `login` signs in again (Claude, Codex); `provider-picker` re-picks a source (OpenCode). */
  kind: 'login' | 'provider-picker';
  /** Reopen the flow. The container owns the panel that then renders. */
  onOpen: () => void;
}

/**
 * The trigger word and test-id namespace for a reconnect flow.
 *
 * "Fix sign-in" only once the sign-in is known to have failed: beside a Ready
 * mark it would say something is broken when nothing is.
 *
 * Exported because the trigger renders twice — here from `sm` up, and inside the
 * opened body below it, where a phone header has no room for a fourth control
 * (design §6). One function, so both copies say the same word.
 *
 * @param kind - Which flow reopens.
 * @param signInBroken - Whether the sign-in new chats would use has failed.
 */
export function reconnectTrigger(
  kind: RuntimeCardReconnect['kind'],
  signInBroken: boolean
): { id: string; label: string } {
  const picker = kind === 'provider-picker';
  const label = signInBroken ? 'Fix sign-in' : picker ? 'Change' : 'Sign in again';
  return { id: picker ? 'change' : 'reconnect', label };
}

/** What a card says in place of Ready once its sign-in has failed. */
export const SIGN_IN_BROKEN_LABEL = 'Sign-in needs fixing';

/** Everything the header is told. */
export interface RuntimeCardHeaderProps {
  /** Runtime type id, e.g. `'claude-code'`. Scopes every test id on the card. */
  type: string;
  /** One line of identity beneath the name, or nothing when the card has none. */
  subtitle?: string | undefined;
  /** Whether the runtime can start a conversation right now. */
  ready: boolean;
  /** Whether the sign-in new chats would use has failed. Replaces the Ready mark. */
  signInBroken: boolean;
  /** Whether new conversations start on this runtime. */
  isDefault: boolean;
  /** Make this the default. Absent means the card cannot offer it. */
  onMakeDefault?: (() => void) | undefined;
  /** The reconnect affordance for a ready runtime, or nothing to reopen. */
  reconnect?: RuntimeCardReconnect | undefined;
  /** Whether the card has a body worth opening — no body, no toggle. */
  toggleable: boolean;
  /** Whether the body is open. */
  expanded: boolean;
  /** Open or close the body. */
  onToggleExpanded: () => void;
  /** Id of the body this header controls, for `aria-controls`. */
  bodyId: string;
  /**
   * The summary line (or the not-ready sentence). Rendered as its own full-width
   * row beneath the identity, and part of the click target that opens the card.
   */
  children?: ReactNode;
}

/**
 * Logo, name, subtitle, readiness, default marker — and the card's click target.
 *
 * Two rows: identity and actions across the top, then the card's own line — the
 * summary, or the sentence a not-ready runtime says instead — spanning the full
 * width beneath them, indented past the logo tile.
 *
 * The identity block IS the button (design §4: the header and summary open the
 * card), which keeps the whole region reachable from the keyboard as one control
 * and keeps every other control a SIBLING of it rather than a descendant. That
 * is why nothing here stops propagation: a control that is not inside the toggle
 * cannot fire it, so changing a model or fixing a sign-in can never collapse the
 * card by accident.
 *
 * @param props - Identity, state, and the two callbacks.
 */
export function RuntimeCardHeader({
  type,
  subtitle,
  ready,
  signInBroken,
  isDefault,
  onMakeDefault,
  reconnect,
  toggleable,
  expanded,
  onToggleExpanded,
  bodyId,
  children,
}: RuntimeCardHeaderProps) {
  const descriptor = getRuntimeDescriptor(type);
  const Icon = descriptor.icon;

  const identity = (
    <>
      <span
        aria-hidden
        className="flex size-9 shrink-0 items-center justify-center rounded-md bg-[var(--runtime-accent)]/10 text-[var(--runtime-accent)]"
      >
        <Icon size={24} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          {/* The name never truncates: it is the one word on the card a person
              navigates by, and "Clau…" beside a Default pill is a card nobody
              can identify. Everything else in the header yields to it — the
              subtitle truncates, and the reconnect trigger leaves the row
              entirely below `sm` (design §6). */}
          <span className="text-sm font-medium whitespace-nowrap">{descriptor.label}</span>
          {isDefault && (
            <Badge
              className="shrink-0 border-[var(--runtime-accent)]/40 bg-[var(--runtime-accent)]/10 text-[var(--runtime-accent)]"
              data-testid={`runtime-default-pill-${type}`}
            >
              Default
            </Badge>
          )}
        </span>
        {subtitle && <span className="text-muted-foreground truncate text-xs">{subtitle}</span>}
      </span>
    </>
  );

  const trigger = reconnect ? reconnectTrigger(reconnect.kind, signInBroken) : null;

  return (
    <div className="flex flex-col gap-1.5 p-4">
      {/* The wider phone gap keeps the chevron's 44px area off the identity button's. */}
      <div className="flex items-start gap-3 max-md:gap-4">
        {toggleable ? (
          <button
            type="button"
            onClick={onToggleExpanded}
            aria-expanded={expanded}
            aria-controls={expanded ? bodyId : undefined}
            className="focus-ring -m-1 flex min-w-0 flex-1 items-start gap-3 rounded-md p-1 text-left"
            data-testid={`runtime-card-toggle-${type}`}
          >
            {identity}
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-start gap-3">{identity}</div>
        )}

        <div className="flex shrink-0 items-center gap-2 pt-0.5">
          {/* One state, never two: "Ready" beside a failed sign-in is a
              contradiction. From `sm` up only; a phone says it on its own line
              under the header, where the words have room. */}
          {ready && signInBroken && (
            <span
              className="text-status-warning-fg hidden items-center gap-1 text-xs whitespace-nowrap sm:inline-flex"
              data-testid={`runtime-sign-in-broken-${type}`}
            >
              <CircleAlert className="size-(--size-icon-xs)" aria-hidden />
              {SIGN_IN_BROKEN_LABEL}
            </span>
          )}
          {ready && !signInBroken && (
            <span
              className="text-status-success-fg inline-flex items-center gap-1 text-xs whitespace-nowrap"
              data-testid={`runtime-ready-${type}`}
            >
              <Check className="size-3.5" />
              {/* The word is redundant next to the mark on a narrow screen, where
                the pill and Connect already say what state the card is in. */}
              <span className="hidden sm:inline">Ready</span>
            </span>
          )}
          {ready && trigger && (
            /* From `sm` up only. On a phone this trigger competed with the name
             for the same row and the name lost ("Clau…"), so below `sm` the card
             carries it in the opened body instead — the same move Make default
             already makes (design §6). */
            <button
              type="button"
              onClick={reconnect?.onOpen}
              className={cn(
                TOUCH_HIT_AREA,
                'focus-ring text-muted-foreground hover:text-foreground hidden rounded-sm text-xs whitespace-nowrap underline-offset-2 transition-colors hover:underline sm:inline-flex'
              )}
              data-testid={`runtime-${trigger.id}-${type}`}
            >
              {trigger.label}
            </button>
          )}
          {/* Only a connected runtime: a card that cannot start a conversation
            offers Connect and nothing else, and its settings unlock after
            (design §1). */}
          {ready && !isDefault && onMakeDefault && (
            <button
              type="button"
              onClick={onMakeDefault}
              className={cn(
                TOUCH_HIT_AREA,
                'focus-ring text-muted-foreground hover:text-foreground hidden rounded-sm text-xs whitespace-nowrap underline-offset-2 transition-colors hover:underline sm:inline-flex'
              )}
              data-testid={`runtime-make-default-${type}`}
            >
              Make default
            </button>
          )}
          {toggleable && (
            /* A second, fully declared toggle for the same body. People aim at a
             chevron, so it takes the click — but it takes it as a real button:
             typed, named, carrying its own state, and in the tab order. That is
             the legitimate shape of a redundant control, and the opposite of the
             `<button aria-hidden tabIndex={-1}>` it replaces, which was the one
             shape ARIA forbids outright — still clickable and still
             programmatically focusable, hidden from the tree that would have
             explained it. Redundant for a keyboard user, who already has the
             identity button beside it; harmless, because both say the same thing
             about the same body. */
            <button
              type="button"
              onClick={onToggleExpanded}
              aria-expanded={expanded}
              aria-controls={expanded ? bodyId : undefined}
              // A not-ready card's body holds setup, not settings — the card's
              // own copy says settings unlock once it's connected, and the
              // label should not promise otherwise.
              aria-label={`${expanded ? 'Hide' : 'Show'} ${descriptor.label} ${ready ? 'settings' : 'setup'}`}
              // -m-1 p-1 grows the 16px glyph to a 24px hit target without
              // moving anything — the identity button plays the same trick.
              // On a phone TOUCH_HIT_AREA takes it to 44, and from `sm` to `md` the
              // extra left margin keeps that off the word button beside it.
              className={cn(
                TOUCH_HIT_AREA,
                'focus-ring text-muted-foreground hover:text-foreground -m-1 inline-flex rounded-sm p-1 transition-colors sm:max-md:ml-1'
              )}
              data-testid={`runtime-card-chevron-${type}`}
            >
              <ChevronDown
                className={cn(
                  'size-(--size-icon-sm) transition-transform',
                  expanded && 'rotate-180'
                )}
              />
            </button>
          )}
        </div>
      </div>

      {/* The card's own line, on its own row — the width of the card rather than
          the width of the name column beside it, indented past the logo tile so
          it still reads as the runtime's sentence (design §4 composite). Cramped
          into the identity column it wrapped to three lines on a desktop while
          the right half of the card sat empty.

          Clicking it opens the card, exactly as clicking the header does — a
          second click target for the one body, kept out of the tab order
          (tabIndex -1) because the identity button above already carries this
          control for the keyboard, and the chevron button now carries it too.
          It is not `aria-hidden`: this line is the card's whole answer at rest,
          and hiding it would hide that answer from anyone not looking at it. */}
      {children &&
        (toggleable ? (
          <button
            type="button"
            tabIndex={-1}
            onClick={onToggleExpanded}
            className="focus-ring w-full rounded-md pl-12 text-left"
            data-testid={`runtime-card-summary-toggle-${type}`}
          >
            {children}
          </button>
        ) : (
          <div className="w-full pl-12">{children}</div>
        ))}
    </div>
  );
}

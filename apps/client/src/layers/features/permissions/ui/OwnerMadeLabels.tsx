/**
 * The pieces every "Agents you made" row shares: the agent's name, truncated
 * with its full text in a tooltip, the neutral chip saying where it came from,
 * the muted line under a DorkBot or moved agent, and where a moved agent is now.
 *
 * @module features/permissions/ui/OwnerMadeLabels
 */
import type { ReactElement } from 'react';
import { Info } from 'lucide-react';
import type { OwnerMadeOrigin } from '@dorkos/shared/permissions';
import { Badge, Tooltip, TooltipContent, TooltipTrigger } from '@/layers/shared/ui';
import { cn } from '@/layers/shared/lib';
import {
  OWNER_MADE_FOLDER_MOVED,
  OWNER_MADE_FOLDER_MOVED_DETAIL,
  OWNER_MADE_ORIGIN_UNKNOWN_DETAIL,
  OWNER_MADE_NOW_IN,
  ownerMadeFolderParts,
  ownerMadeNowInFull,
  ownerMadeOriginLabel,
} from '../lib/owner-made-copy';
import type { OwnerMadeSwitchState } from '../lib/owner-made-state';

/** A name this long or longer may not fit a phone row, so it carries a tooltip. */
const LONG_NAME_CHARS = 24;

/**
 * Wrap a truncated label in a tooltip with its full text, reachable by keyboard.
 * A label that fits is drawn as is.
 */
function WithFullText({
  full,
  long,
  children,
}: {
  full: string;
  long: boolean;
  children: ReactElement;
}) {
  if (!long) return children;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent>{full}</TooltipContent>
    </Tooltip>
  );
}

/**
 * An agent's name, on one line, truncated when it does not fit; a long name
 * shows in full in a tooltip on hover. Keyboard and screen-reader users get the
 * full name from the control it labels.
 *
 * @param props.name - The agent's name.
 * @param props.id - Set on the text, so a control can name itself by it.
 * @param props.className - Extra classes.
 */
export function OwnerMadeAgentName({
  name,
  id,
  className,
}: {
  name: string;
  id?: string;
  className?: string;
}) {
  const long = name.length >= LONG_NAME_CHARS;
  return (
    <WithFullText full={name} long={long}>
      <span id={id} className={cn('min-w-0 truncate rounded-sm text-sm font-medium', className)}>
        {name}
      </span>
    </WithFullText>
  );
}

/**
 * Where an agent came from, as a neutral chip: "Made in DorkOS", "From package:
 * <name>", "Added from a folder", "Built in", "Origin unknown". A long package
 * name truncates, with the full name in a tooltip; "Origin unknown" shows its
 * reason the same way.
 *
 * @param props.origin - The agent's origin.
 * @param props.id - Set on the chip, so a control can be described by it.
 */
export function OwnerMadeOriginChip({ origin, id }: { origin: OwnerMadeOrigin; id?: string }) {
  // "Origin unknown" always carries its reason, in a tooltip and to screen readers.
  const full =
    origin.kind === 'unknown' ? OWNER_MADE_ORIGIN_UNKNOWN_DETAIL : ownerMadeOriginLabel(origin);
  const short = ownerMadeOriginLabel(origin, true);
  const long = short !== full;
  return (
    <WithFullText full={full} long={long}>
      <Badge
        id={id}
        tone="neutral"
        size="xs"
        tabIndex={long ? 0 : undefined}
        className="focus-ring max-w-full shrink-0"
      >
        {long ? (
          <>
            <span aria-hidden>{short}</span>
            <span className="sr-only">{full}</span>
          </>
        ) : (
          short
        )}
      </Badge>
    </WithFullText>
  );
}

/**
 * The muted "Folder moved" chip after the origin chip, on an agent marked
 * before its folder moved. Its reason shows in a tooltip and to screen readers.
 */
export function OwnerMadeMovedChip() {
  return (
    <WithFullText full={OWNER_MADE_FOLDER_MOVED_DETAIL} long>
      <Badge tone="neutral" size="xs" tabIndex={0} className="focus-ring max-w-full shrink-0">
        <span aria-hidden>{OWNER_MADE_FOLDER_MOVED}</span>
        <span className="sr-only">{OWNER_MADE_FOLDER_MOVED_DETAIL}</span>
      </Badge>
    </WithFullText>
  );
}

/**
 * The muted line under DorkBot or an agent whose folder moved. A moved agent's
 * line leads with an info icon; neither is a warning. Nothing for other agents.
 *
 * @param props.state - The agent's switch state.
 * @param props.id - Set on the line, so the switch can be described by it.
 */
export function OwnerMadeStateNote({ state, id }: { state: OwnerMadeSwitchState; id?: string }) {
  if (!state.note) return null;
  return (
    <p id={id} className="text-muted-foreground flex items-start gap-1.5 text-xs">
      {state.kind === 'moved' ? (
        <Info aria-hidden className="mt-px size-(--size-icon-xs) shrink-0" />
      ) : null}
      <span>{state.note}</span>
    </p>
  );
}

/**
 * One muted monospace line saying where a moved agent is now: "Now in", then the
 * parent path (home as `~`), then the folder's own name. When the row is too
 * narrow the parent path gives way first, so the name the person recognises stays
 * whole; only a name too long on its own is cut at its end. The whole path shows
 * on hover, the way the Inbox's source lines do, and is what a screen reader reads.
 *
 * @param props.folder - The agent's folder, an absolute path.
 * @param props.className - Extra classes.
 */
export function OwnerMadeFolderLine({ folder, className }: { folder: string; className?: string }) {
  const full = ownerMadeNowInFull(folder);
  const { parent, leaf } = ownerMadeFolderParts(folder);
  return (
    // A span, not a paragraph: the line also sits inside a tick box's label.
    <span
      title={full}
      className={cn('text-muted-foreground flex max-w-full font-mono text-xs', className)}
    >
      <span aria-hidden className="shrink-0 whitespace-pre">{`${OWNER_MADE_NOW_IN} `}</span>
      {/* The parent shrinks a thousand times faster than the name, so it goes first, but
          never below "~/…": where the folder is stays legible even when its name is cut. */}
      <span aria-hidden className="min-w-[4ch] shrink-[1000] truncate">
        {parent}
      </span>
      <span aria-hidden className="min-w-0 truncate">
        {leaf}
      </span>
      <span className="sr-only">{full}</span>
    </span>
  );
}

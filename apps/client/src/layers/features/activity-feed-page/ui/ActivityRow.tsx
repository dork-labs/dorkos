import { useNavigate } from '@tanstack/react-router';
import { Button, TableRow, TableCell } from '@/layers/shared/ui';
import { cn, internalRoutePath } from '@/layers/shared/lib';
import { ActorBadge, readableSummary } from '@/layers/entities/activity';
import type { ActivityRowItem } from '@/layers/entities/activity';

// ---------------------------------------------------------------------------
// Time formatting
// ---------------------------------------------------------------------------

/**
 * Format a row timestamp according to the spec:
 * - Today → "h:mm a" (e.g., "2:14 AM")
 * - Yesterday → "Yesterday 2:14 AM"
 * - This week (Mon–Sat) → "Monday 2:14 AM"
 * - Older → "Mar 25"
 *
 * @param iso - ISO 8601 timestamp string.
 * @param now - Reference date (injectable for testing).
 */
export function formatActivityTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);

  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);

  const startOfYesterday = new Date(startOfToday);
  startOfYesterday.setDate(startOfYesterday.getDate() - 1);

  // Start of the current week (Sunday = 0)
  const startOfWeek = new Date(startOfToday);
  startOfWeek.setDate(startOfWeek.getDate() - startOfWeek.getDay());

  const timeStr = date.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });

  if (date >= startOfToday) {
    return timeStr;
  }
  if (date >= startOfYesterday) {
    return `Yesterday ${timeStr}`;
  }
  if (date >= startOfWeek) {
    const dayName = date.toLocaleDateString('en-US', { weekday: 'long' });
    return `${dayName} ${timeStr}`;
  }
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

// ---------------------------------------------------------------------------
// ActivityRow
// ---------------------------------------------------------------------------

/** Two lines on a phone, one cut line from `sm` up, where the row is a table row. */
const SUMMARY_LINES = 'max-sm:line-clamp-2 max-sm:whitespace-normal sm:block sm:truncate';

export interface ActivityRowProps {
  /** The row to render: an activity event, or an audit event read as one. */
  item: ActivityRowItem;
  /**
   * Lay the row out for a narrow column (a profile page) at every screen
   * width: no time or actor columns, the actor named inline, as on a phone.
   * Group headers carry the time.
   */
  compact?: boolean;
  className?: string;
}

/**
 * Single compact activity row rendered as a table row.
 *
 * Layout: [time] [ActorBadge] [summary] [link button]
 *
 * Must be rendered inside a `<Table><TableBody>` context. Supports keyboard
 * navigation via `data-activity-row` and roving tabindex.
 *
 * **A row is only interactive when it has somewhere to go.** Two thirds of the
 * rows on Home's Pulse panel carry no `linkPath`, and they used to highlight on
 * hover, take a Tab stop and answer Enter with nothing — three promises of an
 * action that does not exist (DOR-1751). Those rows now render as plain text,
 * and they no longer carry `data-activity-row`, so arrow-key navigation walks
 * only the rows it can actually put focus on.
 *
 * **"Somewhere to go" means a route this app actually serves** (DOR-924).
 * `linkPath` is written by the server, and it used to be cast straight into the
 * router's typed `to` (`item.linkPath as '/'`) — a claim about a string nobody
 * checked. `internalRoutePath` checks it, so a path naming no route, another
 * origin, or a scheme the link seam refuses leaves the row inert rather than
 * handing the router somewhere it cannot go.
 */
export function ActivityRow({ item, compact = false, className }: ActivityRowProps) {
  const navigate = useNavigate();
  const time = formatActivityTime(item.occurredAt);
  const linkPath = item.linkPath ? internalRoutePath(item.linkPath) : null;

  return (
    <TableRow
      data-slot="activity-row"
      data-activity-row={linkPath ? '' : undefined}
      tabIndex={linkPath ? 0 : undefined}
      onKeyDown={
        linkPath
          ? (e) => {
              if (e.key === 'Enter') {
                navigate({ href: linkPath, replace: false });
              }
            }
          : undefined
      }
      className={cn(
        linkPath
          ? 'focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-none'
          : 'hover:bg-transparent',
        className
      )}
    >
      {/* Time and actor — hidden on mobile and when compact (group headers carry the time) */}
      {!compact && (
        <>
          <TableCell className="w-28 py-1.5 pr-0 pl-2 max-sm:hidden">
            <span className="text-muted-foreground text-xs tabular-nums">{time}</span>
          </TableCell>
          <TableCell className="w-24 py-1.5 pr-0 max-sm:hidden">
            <ActorBadge actorType={item.actorType} actorLabel={item.actorLabel} />
          </TableCell>
        </>
      )}

      {/* Summary — on mobile or compact, shows actor label inline */}
      <TableCell
        // Nothing to open: the sentence takes the button's column too.
        colSpan={linkPath ? undefined : 2}
        className={cn('max-w-0 py-1.5', compact ? 'pl-2' : 'max-sm:pl-2')}
      >
        {/* A narrow row wraps to two lines: one line cut most sentences in half. */}
        <span
          className={cn(
            // A long word or path breaks rather than being cut mid-letter.
            'text-foreground/80 text-sm [overflow-wrap:anywhere]',
            compact ? 'line-clamp-2 whitespace-normal' : SUMMARY_LINES
          )}
        >
          <span
            className={cn(
              'text-muted-foreground mr-1 text-xs font-medium',
              !compact && 'sm:hidden'
            )}
          >
            {item.actorLabel}
          </span>
          {readableSummary(item)}
        </span>
      </TableCell>

      {/* Link button */}
      {linkPath && (
        <TableCell className={cn('py-1.5 pr-2 text-right', compact ? 'w-10' : 'w-16 max-sm:w-10')}>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 min-h-[44px] px-2 text-xs sm:min-h-0"
            onClick={() => navigate({ href: linkPath, replace: false })}
          >
            Open →
          </Button>
        </TableCell>
      )}
    </TableRow>
  );
}

/**
 * What a Block Buddy wears around its tile (DOR-3065, DOR-5800).
 *
 * @module shared/ui/buddy-edge
 */
import { cn } from '@/layers/shared/lib/utils';
import { STATUS_DOT_LABEL, type IdentityStatus } from './status-dot';

/**
 * What a buddy wears outside its tile. A state never changes the face, so the
 * words and the ring carry what the pose starts.
 *
 * The 1px plate in the page colour is on every buddy: the genome holds each ground
 * at 3:1 against the page, not against a tinted row, so the plate gives it the
 * page back. `working` draws no ring, because rows keep their own moving dot.
 *
 * These tokens hold bare HSL numbers, so each needs its `hsl()`. Without it the
 * whole shadow is invalid and draws nothing, with no error anywhere.
 */
const BUDDY_EDGE: Record<IdentityStatus, string> = {
  idle: 'shadow-[0_0_0_1px_hsl(var(--background))]',
  working: 'shadow-[0_0_0_1px_hsl(var(--background))]',
  'needs-you':
    'shadow-[0_0_0_1px_hsl(var(--background)),0_0_0_2.5px_hsl(var(--status-warning-fg))]',
  error: 'shadow-[0_0_0_1px_hsl(var(--background)),0_0_0_2.5px_hsl(var(--destructive))]',
};

/**
 * A full buddy's art can fade into the page, so its tile keeps a rim of its own
 * ground. Approved for app tiles up to 48px only, so the tile's own measured width
 * decides: a larger face loses the rim whatever class made it larger.
 */
const BUDDY_RIM = '@max-[49px]:inset-ring-1 inset-ring-(color:--identity-color)';

interface BuddyEdgeProps {
  /** What the agent is doing right now. */
  status: IdentityStatus;
  /** True while the package loads, when the tile's own colour is not known yet. */
  loading: boolean;
  /** Draw the small working dot, for a surface with no moving dot of its own. */
  dot: boolean;
}

/**
 * A buddy's edge, its state in words and, where asked, its working dot.
 *
 * A child of the disc, not the disc's own shadow: an inline `box-shadow` on the
 * disc would beat the Mark tier's hover ring, which is also a box-shadow.
 */
export function BuddyEdge({ status, loading, dot }: BuddyEdgeProps) {
  return (
    <>
      <span
        aria-hidden
        data-slot="identity-buddy-edge"
        className={cn(
          '@container pointer-events-none absolute inset-0 rounded-[inherit]',
          BUDDY_EDGE[status]
        )}
      >
        {!loading && (
          <span
            data-slot="identity-buddy-rim"
            className={cn('absolute inset-0 rounded-[inherit]', BUDDY_RIM)}
          />
        )}
      </span>
      {dot && status === 'working' && (
        // Smaller than the emoji's dot and outside the corner: a buddy's eyes reach
        // near its edge, and the usual dot covers one on most of them.
        <span
          aria-hidden
          data-slot="identity-buddy-dot"
          className="bg-status-success ring-background pointer-events-none absolute -top-[3px] -right-[3px] size-1.5 rounded-full ring-1 motion-safe:animate-pulse max-md:-top-1 max-md:-right-1"
        />
      )}
      {status !== 'idle' && <span className="sr-only">{STATUS_DOT_LABEL[status]}</span>}
    </>
  );
}

/**
 * The shell every pushed page shares: a way back, who this is about, a title —
 * and then the content owns the rest of the height (spec
 * `profile-unification` §1.3).
 *
 * @module features/profile/ui/ProfilePage
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft } from 'lucide-react';
import type { TeamMember } from '@dorkos/shared/team-schemas';
import { useComputerWords } from '@/layers/entities/config';
import { profileStatusText } from '../lib/profile-status';
import { hasUnsavedProfileEdits } from '../model/profile-leave-guard';
import { useProfileScope } from '../model/profile-scope';
import { DiscardChangesDialog } from './DiscardChangesDialog';
import { ProfileFace } from './ProfileFace';

export interface ProfilePageProps {
  /** The identity the page is about — the strip is its lockup. */
  member: TeamMember;
  /** The page's own name, drawn as its `h2`. */
  title: string;
  /** Optional detail beside the title — a count, a file name and size. */
  meta?: ReactNode;
  /** Go back to the profile root. */
  onBack: () => void;
  /** The page's content. It gets the remaining height. */
  children: ReactNode;
}

/**
 * A full-height page under a fixed top.
 *
 * Two things are load-bearing about the order here. The back button is **first
 * in the DOM**, so a keyboard or a screen reader meets the way out before the
 * content — a page that takes the whole panel needs its exit reachable without
 * traversing it. And focus lands on the **title** when the page arrives, not on
 * the back button: the title is what the page IS, and starting on "Back" reads
 * the way out before the destination.
 */
export function ProfilePage({ member, title, meta, onBack, children }: ProfilePageProps) {
  // Whose panel this page belongs to — the leave guard counts per panel, so
  // a dirty editor in the sheet cannot hold the docked profile's back button.
  const scope = useProfileScope();
  const heading = useRef<HTMLHeadingElement>(null);
  const { phrase } = useComputerWords();
  const status = profileStatusText(member, new Date(), 0, phrase);
  // Asked at the moment you leave, not held as state: the pages that save on a
  // button are the only ones that can have anything pending, and they register
  // it themselves (`profile-leave-guard`).
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    heading.current?.focus();
  }, []);

  function back() {
    if (hasUnsavedProfileEdits(scope)) return setConfirming(true);
    onBack();
  }

  return (
    <div data-slot="profile-page" className="flex min-h-0 flex-1 flex-col">
      {/* The sheet home pins its own close X in this corner (`SheetContent`, at
          top-4 right-4), so the strip steps aside for it there. On a phone the
          X is a 44px tap target 16px from the edge, so it reaches 60px in, and
          the strip keeps exactly that clear (measured at 390px). Less than that
          and the status sentence ran under the X and ate part of its tap zone. */}
      <div className="flex items-center gap-2 px-2 pt-2 pb-1 group-data-[home=sheet]/profile:pr-15">
        <button
          type="button"
          onClick={back}
          aria-label="Back to profile"
          className="focus-ring text-muted-foreground hover:text-foreground -ml-1 flex shrink-0 items-center gap-0.5 rounded-md py-1 pr-1.5 pl-0.5 text-sm transition-colors"
        >
          <ChevronLeft aria-hidden className="size-4" />
          Profile
        </button>
        {/* The strip: the same face, one line of who and what they are doing.
            It is decoration for a screen reader — the heading below names the
            page and the back button names the way out — but it is the whole
            reason a full-height page does not feel like a different panel. */}
        <div className="flex min-w-0 flex-1 items-center gap-1.5" data-slot="profile-strip">
          <ProfileFace member={member} size="sm" />
          {/* One line on a desktop; on a phone the status gets its own line, so
              a long name truncates instead of pushing the status under the X. */}
          <div className="flex min-w-0 flex-col md:flex-row md:items-center md:gap-1.5">
            <span
              className="min-w-0 truncate text-sm leading-5 font-medium"
              title={member.displayName}
              data-slot="profile-strip-name"
            >
              {member.displayName}
            </span>
            <span className="text-muted-foreground min-w-0 truncate text-xs leading-4 md:shrink-0">
              <span className="max-md:hidden">· </span>
              {status.text}
            </span>
          </div>
        </div>
      </div>

      <div className="flex items-baseline gap-2 px-3 pt-1 pb-2">
        <h2
          ref={heading}
          tabIndex={-1}
          className="text-base font-semibold outline-none"
          data-slot="profile-page-title"
        >
          {title}
        </h2>
        {meta && <span className="text-muted-foreground text-xs">{meta}</span>}
      </div>

      {/* A flex column, not a block: §1.3 gives the content the remaining
          height, and a page that wants to USE it — the full-height convention
          editors, the Sessions list with its own scroll — needs a parent whose
          `flex-1` means something. A page that only wants its content height is
          unaffected; it simply does not ask to grow. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-auto px-3 pb-4">{children}</div>

      <DiscardChangesDialog
        open={confirming}
        onKeep={() => setConfirming(false)}
        onDiscard={() => {
          setConfirming(false);
          onBack();
        }}
      />
    </div>
  );
}

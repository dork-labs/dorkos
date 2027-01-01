/**
 * The account menu, connected to who you actually are.
 *
 * Split from {@link AccountMenu} for the reason the profile drawer is split:
 * the menu stays presentational and testable without a transport, and this half
 * answers "whose face is that, and what do its items do".
 *
 * @module features/profile/ui/AccountMenuContainer
 */
import { useCallback } from 'react';
import { toast } from 'sonner';
import { useProfileDeepLink, useSettingsDeepLink } from '@/layers/shared/model';
import { useTeamRoster } from '@/layers/entities/team';
import { useComputerWords, useIsHub } from '@/layers/entities/config';
import { useCurrentUser, useSignOut } from '@/layers/features/auth';
import { AccountMenu } from './AccountMenu';
import { AccountMenuRows } from './AccountMenuRows';

/** Props for {@link AccountMenuContainer}. */
export interface AccountMenuContainerProps {
  /**
   * How to draw it.
   *
   * `'trigger'` (the default) is the disc with its own menu behind it.
   * `'rows'` is the same items with no disc, for a menu that already has a
   * trigger — the sidebar footer's `⋯`, which folds these in because a seventh
   * control in a 272px strip measurably overflows it (BC-47).
   */
  variant?: 'trigger' | 'rows';
  /**
   * Whether the rows include Settings. Default true; `'trigger'` ignores it.
   * See {@link AccountMenuRowsProps.showSettings}.
   */
  showSettings?: boolean;
  /**
   * Rows variant only.
   *
   * See {@link AccountMenuRowsProps.showViewProfile}.
   */
  showViewProfile?: boolean;
}

/**
 * Draw the operator's own identity, with their menu behind it.
 *
 * The roster read is unconditional here rather than gated, and it costs nothing
 * extra: it shares one cache entry with the Team page and the profile
 * (`TEAM_ROSTER_KEY`), so the sidebar asking for it once is the request those
 * surfaces would otherwise each make.
 *
 * @param props - How to draw it. See {@link AccountMenuContainerProps}.
 */
export function AccountMenuContainer({
  variant = 'trigger',
  showSettings = true,
  showViewProfile = true,
}: AccountMenuContainerProps = {}) {
  const roster = useTeamRoster();
  const { open: openProfile } = useProfileDeepLink();
  const { open: openSettings } = useSettingsDeepLink();
  const currentUser = useCurrentUser();
  const signOut = useSignOut();
  const computer = useComputerWords();
  // On the web this signs out of the DorkOS account, not out of a computer.
  const signOutLabel = useIsHub() ? 'Sign out' : `Sign out of ${computer.phrase}`;

  const self = roster.data?.members.find((member) => member.isSelf);

  const handleViewProfile = useCallback(() => {
    if (self) openProfile(self.id);
  }, [self, openProfile]);

  // Deliberately no tab argument: this is the generic way into Settings, so it
  // lands on the dialog's own default. Editing your profile has its own route
  // through this menu — View profile, then Edit — and making the plain Settings
  // item jump to the Profile tab would give the menu two doors to one room and
  // none to the rest of it.
  const handleOpenSettings = useCallback(() => openSettings(), [openSettings]);

  const handleSignOut = useCallback(async () => {
    const result = await signOut.run();
    // A failed sign-out leaves the person signed IN while the menu closes, which
    // looks exactly like success. Swallowing it would be the worst kind of quiet
    // — a toast is the only surface left once the menu is gone.
    if (!result.ok) {
      toast.error('Couldn’t sign out', {
        description: result.error?.message ?? 'Try again.',
      });
    }
  }, [signOut]);

  if (!self) return null;

  const props = {
    member: self,
    // Login is optional and off by default (ADR-0320). No account, no session
    // to end — so the item is absent rather than present and inert.
    canSignOut: currentUser !== null,
    onViewProfile: handleViewProfile,
    onOpenSettings: handleOpenSettings,
    onSignOut: handleSignOut,
    signOutLabel,
  };

  return variant === 'rows' ? (
    <AccountMenuRows {...props} showSettings={showSettings} showViewProfile={showViewProfile} />
  ) : (
    <AccountMenu {...props} />
  );
}

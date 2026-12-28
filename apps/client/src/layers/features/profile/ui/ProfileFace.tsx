/**
 * The one face the profile draws — big in the portrait, small in a pushed
 * page's strip, and the same disc travelling between them (spec
 * `profile-unification` §1.3, motion).
 *
 * @module features/profile/ui/ProfileFace
 */
import { motion, useReducedMotion } from 'motion/react';
import type { TeamMember } from '@dorkos/shared/team-schemas';
import { useBlockBuddies } from '@/layers/shared/lib';
import { IdentityAvatar } from '@/layers/shared/ui';
import { teamMemberFace } from '@/layers/entities/team';
import { profileScopeKey, useProfileScope, type ProfileScopeValue } from '../model/profile-scope';

/**
 * The shared-layout id the portrait and the strip share.
 *
 * One PROFILE has exactly one face on screen at a time, which is what makes the
 * portrait *shrink into* the strip rather than one disc vanishing while another
 * appears somewhere else. But the app can have two profiles up at once — the
 * docked profile of the session you are in, and a sheet over it for somebody
 * else — and a single global id would have `motion` fly one identity's face
 * across the screen into the other's. Keyed by panel and identity
 * (`profile-scope`), each profile's face travels only within its own.
 */
function faceLayoutId(scope: ProfileScopeValue | null): string | undefined {
  const key = profileScopeKey(scope);
  return key === null ? undefined : `profile-face:${key}`;
}

/** How long the portrait takes to become the strip. Position only, ~250 ms. */
const FACE_TRANSITION = { duration: 0.25, ease: [0.4, 0, 0.2, 1] } as const;

export interface ProfileFaceProps {
  /** Whose face. */
  member: TeamMember;
  /** `lg` in the portrait, `sm` in a page's strip. A Block Buddy's portrait is drawn larger. */
  size: 'lg' | 'sm';
  /** True while a turn of its is running this second. Only a portrait's buddy shows it. */
  working?: boolean;
  /** Wrapper classes — the portrait uses this for its own press affordance. */
  className?: string;
}

/**
 * Draw an identity's disc, tracked across the push so it travels.
 *
 * **`motion` bypasses the global reduced-motion reset** (it writes inline
 * styles from JS), so this branches on `useReducedMotion` and renders a plain
 * disc when the preference is set — off, not shortened. The face still ends up
 * in the right place; it simply gets there without the flight.
 */
export function ProfileFace({ member, size, working = false, className }: ProfileFaceProps) {
  const face = teamMemberFace(member);
  const isPortraitBuddy = useBlockBuddies().worn(face) !== undefined && size === 'lg';
  const reduced = useReducedMotion();
  const scope = useProfileScope();

  const avatar = (
    <IdentityAvatar
      // The header says the state in a sentence of its own.
      aria-hidden={isPortraitBuddy || undefined}
      size={isPortraitBuddy ? 'hero' : size}
      status={isPortraitBuddy && working ? 'working' : 'idle'}
      kind={face.kind}
      color={face.color}
      emoji={face.emoji}
      imageUrl={face.imageUrl}
      nickname={face.nickname}
      fallback={face.fallback}
      origin={face.origin}
    />
  );

  if (reduced) return <span className={className}>{avatar}</span>;

  return (
    <motion.span
      layoutId={faceLayoutId(scope)}
      transition={FACE_TRANSITION}
      className={className}
      style={{ display: 'inline-flex' }}
    >
      {avatar}
    </motion.span>
  );
}

/**
 * One agent's face, drawn by whichever avatar package is loaded (DOR-3065).
 *
 * @module shared/ui/avatar-view
 */
import { memo } from 'react';
import type { AvatarExpression, AvatarPackage } from '@/layers/shared/lib/avatar-package/types';
import { useIsMobile } from '@/layers/shared/model';

interface AvatarViewProps {
  /** The loaded package. Passed in, so no package reaches the entry chunk. */
  package: AvatarPackage;
  /** The pose to hold. */
  expression: AvatarExpression;
  /** The agent's stored nickname: whose face this is. */
  nickname: string;
  /** The tile's side in pixels. */
  size: number;
  /** The side on a phone, where the slot differs. */
  phoneSize?: number;
}

/**
 * Draws the face from the package, filling its parent.
 *
 * `dangerouslySetInnerHTML` is safe here: {@link AvatarPackage.draw} answers with
 * markup holding no text of its own, and Block Buddies hashes the nickname before
 * it draws, so no name a person or an agent chose can reach this markup. `size`
 * and `phoneSize` are always our own constants.
 */
export const AvatarView = memo(function AvatarView({
  package: avatarPackage,
  expression,
  nickname,
  size,
  phoneSize,
}: AvatarViewProps) {
  const isMobile = useIsMobile();
  const svg = avatarPackage.draw(nickname, isMobile && phoneSize ? phoneSize : size, expression);
  if (svg === null) return null;
  return (
    <span
      aria-hidden
      data-slot="avatar-view"
      data-package={avatarPackage.id}
      // Important, because buttons and menu rows size every icon inside them to 16px,
      // which left a gap between the face and its tile (DOR-5800).
      className="block size-full rounded-[inherit] [&>svg]:block [&>svg]:size-full!"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
});

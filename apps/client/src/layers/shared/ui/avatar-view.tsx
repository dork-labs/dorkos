/**
 * One agent's face, drawn by whichever avatar package is loaded (DOR-3065).
 *
 * @module shared/ui/avatar-view
 */
import { memo, useRef } from 'react';
import type { AvatarExpression, AvatarPackage } from '@/layers/shared/lib/avatar-package/types';
import { useMovingAvatar } from '@/layers/shared/lib/avatar-motion/use-moving-avatar';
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
  /** Play its entrance, the first time this agent appears in a session. */
  entrance?: boolean;
}

/**
 * Draws the face from the package, filling its parent. The drawing is always the
 * still pose; the motion engine lays each movement over it and takes it away.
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
  entrance = false,
}: AvatarViewProps) {
  const isMobile = useIsMobile();
  const root = useRef<HTMLSpanElement>(null);
  const side = isMobile && phoneSize ? phoneSize : size;
  const svg = avatarPackage.draw(nickname, side, expression);
  useMovingAvatar(root, { package: avatarPackage, nickname, size: side, expression, entrance });
  if (svg === null) return null;
  return (
    <span
      ref={root}
      aria-hidden
      data-slot="avatar-view"
      data-package={avatarPackage.id}
      className="group/avatar-view relative block size-full rounded-[inherit]"
    >
      <span
        // The svg's size is important, because buttons and menu rows size every icon
        // inside them to 16px, which left a gap between the face and its tile (DOR-5800).
        className="block size-full rounded-[inherit] group-data-[avatar-motion=moving]/avatar-view:invisible [&>svg]:block [&>svg]:size-full!"
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    </span>
  );
});

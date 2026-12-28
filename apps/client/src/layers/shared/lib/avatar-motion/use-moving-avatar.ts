import { useLayoutEffect, type RefObject } from 'react';
import { dropAvatar, showAvatar, type MovingFace } from './engine';

/**
 * Hand an avatar to the motion engine for as long as it is on the page.
 *
 * A layout effect, so a change starts from the old pose before the browser has
 * painted the new still drawing.
 *
 * @param ref - The avatar's own element.
 * @param face - What it shows.
 */
export function useMovingAvatar(ref: RefObject<HTMLElement | null>, face: MovingFace): void {
  const { package: avatarPackage, nickname, size, expression, entrance } = face;
  useLayoutEffect(() => {
    const root = ref.current;
    if (root) showAvatar(root, { package: avatarPackage, nickname, size, expression, entrance });
  }, [ref, avatarPackage, nickname, size, expression, entrance]);

  useLayoutEffect(() => {
    const root = ref.current;
    return () => {
      if (root) dropAvatar(root);
    };
  }, [ref]);
}

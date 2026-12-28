/**
 * @vitest-environment jsdom
 *
 * A face on the page is in the motion engine's hands from mount to unmount
 * (DOR-3065). The engine's own rules are tested beside it.
 */
import { StrictMode } from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { blockBuddies } from '@/layers/shared/lib/avatar-package/block-buddies';
import type { AvatarExpression } from '@/layers/shared/lib/avatar-package/types';
import { AvatarView } from '../avatar-view';

const watched = new Set<Element>();

beforeEach(() => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    new Proxy({}, { get: () => () => {}, set: () => true }) as unknown as null
  );
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private tell: (entries: unknown[]) => void) {}
      observe(target: Element) {
        watched.add(target);
        this.tell([{ target, isIntersecting: true }]);
      }
      unobserve(target: Element) {
        watched.delete(target);
      }
    }
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('plays a change over the drawing and lets go when it leaves the page', () => {
  const view = (expression: AvatarExpression) => (
    <StrictMode>
      <AvatarView
        package={blockBuddies}
        nickname="Example Name"
        size={28}
        expression={expression}
      />
    </StrictMode>
  );
  const { container, rerender } = render(view('idle'));
  const still = container.querySelector('svg')!.outerHTML;
  expect(container.querySelector('canvas')).toBeNull();
  expect(watched.size).toBe(1);

  rerender(view('error'));
  // The new still is already underneath, hidden while the canvas plays.
  expect(container.querySelector('svg')!.outerHTML).not.toBe(still);
  expect(container.querySelectorAll('canvas')).toHaveLength(1);
  expect(container.querySelector('[data-avatar-motion="moving"]')).not.toBeNull();

  rerender(<StrictMode />);
  expect(watched.size).toBe(0);
});

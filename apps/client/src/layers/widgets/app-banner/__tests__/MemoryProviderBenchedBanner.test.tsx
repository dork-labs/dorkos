/**
 * @vitest-environment jsdom
 */
/**
 * The standing row for a memory backend DorkOS is not actually using.
 *
 * The rule deciding WHEN this banner is eligible lives in the descriptor
 * (`model/use-app-banners.tsx`, covered by `use-app-banners.test.tsx` — the
 * `configuredId !== activeId` gate and the leak-proofing regression test live
 * there, not here, since this component's own props carry no `benchReason` to
 * leak in the first place). Its wording for both cases is read there too,
 * through the real wiring. What is pinned here: it reads as a warning rather
 * than a flat note, and cannot be dismissed away.
 */
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { MemoryProviderBenchedBanner } from '../ui/MemoryProviderBenchedBanner';

// motion reads matchMedia (reduced-motion) which jsdom does not implement.
beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: () => ({
      matches: false,
      media: '',
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
});

afterEach(cleanup);

describe('MemoryProviderBenchedBanner', () => {
  it('is a warning in both cases — an operator did not choose either outcome', () => {
    render(<MemoryProviderBenchedBanner configuredId="acme-memory" benched />);
    expect(screen.getByRole('status')).toHaveAttribute('data-variant', 'warning');
    cleanup();
    render(<MemoryProviderBenchedBanner configuredId="acme-memory" benched={false} />);
    expect(screen.getByRole('status')).toHaveAttribute('data-variant', 'warning');
  });

  it('cannot be dismissed — the condition is standing, not an announcement', () => {
    render(<MemoryProviderBenchedBanner configuredId="acme-memory" benched />);
    expect(screen.queryByRole('button', { name: /dismiss/i })).not.toBeInTheDocument();
  });
});

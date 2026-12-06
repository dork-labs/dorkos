// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { InstalledPackage } from '@dorkos/shared/marketplace-schemas';
import { useUpdateFromLink } from '../model/use-security-update-links';

const flow = { name: 'flow', installPath: '/p/flow' } as InstalledPackage;

describe('useUpdateFromLink (DOR-3069)', () => {
  it('opens the update the link names once ready, then spends the link', () => {
    const link = { target: '/p/flow', spend: vi.fn() };
    const open = vi.fn();

    const { rerender } = renderHook(({ ready }) => useUpdateFromLink(link, [flow], ready, open), {
      initialProps: { ready: false },
    });
    expect(open).not.toHaveBeenCalled();
    rerender({ ready: true });

    expect(open).toHaveBeenCalledWith(flow);
    expect(link.spend).toHaveBeenCalledTimes(1);
  });

  it('spends a link to an installation that is gone without opening anything', () => {
    const link = { target: '/p/gone', spend: vi.fn() };
    const open = vi.fn();

    renderHook(() => useUpdateFromLink(link, [flow], true, open));

    expect(open).not.toHaveBeenCalled();
    expect(link.spend).toHaveBeenCalled();
  });

  it('does nothing without a link', () => {
    const link = { target: undefined, spend: vi.fn() };
    const open = vi.fn();

    renderHook(() => useUpdateFromLink(link, [flow], true, open));

    expect(open).not.toHaveBeenCalled();
    expect(link.spend).not.toHaveBeenCalled();
  });
});

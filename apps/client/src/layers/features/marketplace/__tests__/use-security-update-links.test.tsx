// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { InstalledPackage } from '@dorkos/shared/marketplace-schemas';
import { useUpdateFromLink } from '../model/use-security-update-links';

const navigate = vi.hoisted(() => vi.fn());
let search: Record<string, unknown> = {};
vi.mock('@/layers/shared/model', () => ({
  useSafeNavigate: () => navigate,
  useSafeSearch: () => search,
}));
vi.mock('@/layers/entities/marketplace', () => ({ useUpdateNotices: () => ({ data: undefined }) }));
afterEach(() => {
  vi.clearAllMocks();
  search = {};
});

const flow = { name: 'flow', installPath: '/p/flow' } as InstalledPackage;

describe('useUpdateFromLink (DOR-3069)', () => {
  it('opens the update the link names once ready, then spends the link', () => {
    search = { view: 'installed', update: '/p/flow' };
    const open = vi.fn();

    const { rerender } = renderHook(({ ready }) => useUpdateFromLink([flow], ready, open), {
      initialProps: { ready: false },
    });
    expect(open).not.toHaveBeenCalled();
    rerender({ ready: true });

    expect(open).toHaveBeenCalledWith(flow);
    expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ replace: true }));
    const next = navigate.mock.calls[0]![0].search({ view: 'installed', update: '/p/flow' });
    expect(next).toEqual({ view: 'installed', update: undefined });
  });

  it('spends a link to an installation that is gone without opening anything', () => {
    search = { update: '/p/gone' };
    const open = vi.fn();

    renderHook(() => useUpdateFromLink([flow], true, open));

    expect(open).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalled();
  });
});

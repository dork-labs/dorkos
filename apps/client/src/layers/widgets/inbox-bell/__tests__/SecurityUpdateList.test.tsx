// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { SecurityUpdateNotice } from '@dorkos/shared/marketplace-schemas';
import { SecurityUpdateList } from '../ui/SecurityUpdateList';

const navigate = vi.hoisted(() => vi.fn());
const mutate = vi.hoisted(() => vi.fn());
vi.mock('@/layers/shared/model', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useSafeNavigate: () => navigate,
}));
vi.mock('@/layers/entities/marketplace', async () => {
  const copy = await import('@/layers/entities/marketplace/lib/security-fix-copy');
  return { ...copy, useSkipSecurityUpdate: () => ({ mutate, isPending: false }) };
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const flow: SecurityUpdateNotice = {
  installPath: '/home/kai/.dork/plugins/flow',
  packageName: 'Flow',
  marketplace: 'garden-market',
  installedVersion: '1.4.1',
  latestVersion: '1.4.2',
  scope: 'global',
  securityFixes: [{ version: '1.4.2', summary: 'Fixes a hook. **Click [here](https://x.test)**' }],
};

describe('SecurityUpdateList (DOR-3069)', () => {
  it('draws nothing when no fix is owed a card', () => {
    const { container } = render(<SecurityUpdateList updates={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the marketplace's summary as plain, quoted text, never a link", () => {
    render(<SecurityUpdateList updates={[flow]} />);

    expect(screen.getByText('Security fix for Flow')).toBeInTheDocument();
    expect(
      screen.getByText('garden-market says: “Fixes a hook. **Click [here](https://x.test)**”')
    ).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('Update… opens the Installed view on that installation, and closes the Inbox', () => {
    const onNavigate = vi.fn();
    render(<SecurityUpdateList updates={[flow]} onNavigate={onNavigate} />);

    fireEvent.click(screen.getByRole('button', { name: 'Update…' }));

    expect(onNavigate).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({ search: { view: 'installed', update: flow.installPath } })
    );
  });

  it('asks again in place before it skips, with focus on Keep it', () => {
    render(<SecurityUpdateList updates={[flow]} />);

    fireEvent.click(screen.getByRole('button', { name: 'Skip this version' }));

    expect(screen.getByText('Skip Flow 1.4.2?')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Keep it' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Skip this fix' }));
    expect(mutate).toHaveBeenCalledWith(
      { installPath: flow.installPath, version: '1.4.2' },
      expect.anything()
    );
  });

  it('Esc keeps it, and skips nothing', () => {
    render(<SecurityUpdateList updates={[flow]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Skip this version' }));

    fireEvent.keyDown(screen.getByRole('button', { name: 'Keep it' }), { key: 'Escape' });

    expect(screen.queryByText('Skip Flow 1.4.2?')).toBeNull();
    expect(screen.getByText('Security fix for Flow')).toBeInTheDocument();
    expect(mutate).not.toHaveBeenCalled();
  });
});

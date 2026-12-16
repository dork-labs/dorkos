/**
 * DOR-4852: an update card lists which files the new version adds, changes
 * and removes, after its new reach, and says how many more it did not list.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { MarketplaceFileChanges } from '../ui/MarketplaceFileChanges';

describe('MarketplaceFileChanges', () => {
  it('counts each list closed, and names every path inside', () => {
    const { container } = render(
      <MarketplaceFileChanges
        files={{ added: ['server.ts'], changed: ['index.ts', 'a.ts'], removed: [], more: 2 }}
      />
    );
    expect(screen.getByText('Files: 1 added, 2 changed, 2 more')).toBeInTheDocument();
    // Closed by default: the reach above is what to read first.
    expect(container.querySelector('details')).not.toHaveAttribute('open');
    expect(screen.getByText('server.ts')).toBeInTheDocument();
    expect(screen.getByText('2 more not listed.')).toBeInTheDocument();
  });

  it('says so when no file changes', () => {
    render(<MarketplaceFileChanges files={{ added: [], changed: [], removed: [], more: 0 }} />);
    expect(screen.getByText('No files change')).toBeInTheDocument();
  });
});

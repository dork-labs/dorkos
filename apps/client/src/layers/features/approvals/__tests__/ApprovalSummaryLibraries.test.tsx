/**
 * DOR-2393 review: npm libraries an update keeps are counted on their own line,
 * never folded into "things it already runs".
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect } from 'vitest';
import type { ReactNode } from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { MarketplaceApprovalSummary } from '@dorkos/shared/approval-schemas';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { TransportProvider } from '@/layers/shared/model';
import { ApprovalMarketplaceSummary } from '../ui/ApprovalMarketplaceSummary';

function summary(unchangedLibraryCount?: number): MarketplaceApprovalSummary {
  return {
    operation: 'update',
    fullDetailLength: 6165,
    packages: [
      {
        name: 'sample',
        where: 'plugin, installed globally',
        fromVersion: '1.0.0',
        toVersion: '1.1.0',
        power: 'adds',
        unchangedCount: 3,
        ...(unchangedLibraryCount !== undefined && { unchangedLibraryCount }),
        risks: [
          {
            kind: 'dependency',
            change: 'new',
            text: 'Downloads the npm library "left-pad" "1.3.0"',
          },
        ],
      },
    ],
  };
}

function renderSummary(value: MarketplaceApprovalSummary) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <TransportProvider transport={createMockTransport()}>{children}</TransportProvider>
      </QueryClientProvider>
    );
  }
  return render(<ApprovalMarketplaceSummary approvalId="a1" summary={value} />, {
    wrapper: Wrapper,
  });
}

describe('ApprovalMarketplaceSummary: libraries an update keeps', () => {
  it('says how many npm libraries stay the same, apart from what it runs', () => {
    renderSummary(summary(2));

    expect(screen.getByText('3 things it already runs stay the same')).toBeInTheDocument();
    expect(
      screen.getByText('2 npm libraries it already downloads stay the same')
    ).toBeInTheDocument();
  });

  it('says nothing about libraries when none stay the same', () => {
    renderSummary(summary());

    expect(screen.queryByText(/npm libraries? it already downloads/)).not.toBeInTheDocument();
  });
});

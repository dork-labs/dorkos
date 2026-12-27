// @vitest-environment jsdom
/**
 * A card's "Ask less next time" inside the Inbox (spec `fewer-asks` §8.4): Esc closes only the
 * strip, and the confirm sheet a save opens leaves the Inbox open under it, so "Saved" is seen.
 */
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PendingApproval } from '@dorkos/shared/approval-schemas';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>();
  return { ...actual, useNavigate: () => vi.fn() };
});

import { finishActionStepUp, requestActionStepUp } from '@/layers/shared/lib';
import { EventStreamProvider, TransportProvider } from '@/layers/shared/model';
import { ActionStepUpHost } from '@/layers/features/auth';
import { InboxBell } from '../ui/InboxBell';

const CARD: PendingApproval = {
  approvalId: '01JZ0000000000000000000001',
  capabilityId: 'marketplace.uninstall',
  capabilityTitle: 'Uninstall a marketplace package',
  tier: 'destructive',
  summary: 'Uninstall "sentry-monitor"',
  requestedBy: 'dorkbot',
  hasAgentPath: true,
  area: null,
  alwaysOffered: false,
  answerNeedsStepUp: false,
  requestedAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 90 * 60_000).toISOString(),
  askLess: { offers: [{ kind: 'trust-settings' }] },
};

beforeAll(() => {
  // Radix popovers measure; jsdom has no layout.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  })) as never;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** The Inbox open on the card, and the card's strip open. */
async function openStrip() {
  vi.spyOn(globalThis, 'fetch').mockImplementation(
    async () => new Response(JSON.stringify({}), { status: 404 })
  );
  const transport = createMockTransport({
    listPendingApprovals: vi.fn().mockResolvedValue({ approvals: [CARD] }),
  });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}
    >
      <TransportProvider transport={transport}>
        <EventStreamProvider>
          <InboxBell />
          <ActionStepUpHost />
        </EventStreamProvider>
      </TransportProvider>
    </QueryClientProvider>
  );
  const user = userEvent.setup();
  await user.click(await screen.findByTestId('inbox-bell'));
  const trigger = await screen.findByRole('button', { name: 'Ask less next time' });
  await user.click(trigger);
  return { user, trigger, panel: screen.getByRole('group', { name: 'Ask less next time' }) };
}

it('Esc closes the strip first, then the Inbox', async () => {
  const { user, trigger, panel } = await openStrip();
  await user.keyboard('{Escape}');
  expect(panel).not.toBeVisible();
  expect(trigger).toHaveFocus();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(trigger).not.toBeInTheDocument());
});

it('stays open under the confirm sheet a save opens', async () => {
  const { panel } = await openStrip();
  const id = '01JSAMPLEHE1DACT10N0000000';
  act(() => void requestActionStepUp(id));
  await screen.findByRole('alertdialog');
  expect(panel).toBeInTheDocument();
  act(() => finishActionStepUp(id, { kind: 'not-confirmed' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(panel).toBeInTheDocument();
});

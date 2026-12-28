/**
 * The stack of approval cards, and the cap it is honest about.
 *
 * The cap exists so a long queue is never endless, and the line under it exists
 * so a hidden request is never silent. Both are about REQUESTS — things still
 * waiting for an answer — which stopped being the same thing as "cards" the
 * moment the settling hold began merging answered ones back into this list.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, cleanup, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PendingApproval } from '@dorkos/shared/approval-schemas';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { TransportProvider } from '@/layers/shared/model';
import { Popover, PopoverContent, PopoverTrigger } from '@/layers/shared/ui';
import { discardSettlingApprovals, holdDecidedApproval } from '../model/settling-approvals';
import { ApprovalList } from '../ui/ApprovalList';

/** Build the nth pending approval. */
function buildApproval(index: number, overrides: Partial<PendingApproval> = {}): PendingApproval {
  return {
    approvalId: `01JZ000000000000000000000${index}`,
    capabilityId: 'marketplace.uninstall',
    capabilityTitle: `Uninstall package ${index}`,
    tier: 'act',
    summary: `Uninstall "package-${index}"`,
    requestedBy: '/Users/dev/agents/dorkbot',
    hasAgentPath: true,
    area: null,
    alwaysOffered: false,
    requestedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 90 * 60_000).toISOString(),
    ...overrides,
  };
}

/** Render the list over a mock transport, on the page or in an open panel. */
function renderList(
  approvals: PendingApproval[],
  transport = createMockTransport(),
  inPanel = false
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <TransportProvider transport={transport}>{children}</TransportProvider>
      </QueryClientProvider>
    );
  }
  const list = <ApprovalList approvals={approvals} />;
  return render(
    inPanel ? (
      <Popover defaultOpen>
        <PopoverTrigger>Inbox</PopoverTrigger>
        <PopoverContent>{list}</PopoverContent>
      </Popover>
    ) : (
      list
    ),
    { wrapper: Wrapper }
  );
}

/** How many cards are actually drawn. */
function cardCount() {
  return document.querySelectorAll('[data-slot="approval-card"]').length;
}

afterEach(() => {
  cleanup();
  discardSettlingApprovals();
  vi.clearAllMocks();
});

describe('ApprovalList’s cap', () => {
  it('caps a long queue and says how many it is holding back', () => {
    renderList(Array.from({ length: 8 }, (_unused, index) => buildApproval(index)));

    expect(cardCount()).toBe(6);
    expect(
      screen.getByText('2 more requests are waiting. Answer some to see them.')
    ).toBeInTheDocument();
  });

  it('keeps a receipt visible instead of spending a cap slot deciding against it', () => {
    // Seven waiting, one answered: six live plus one held is seven cards, and a
    // blind `slice(0, 6)` cut the receipt — the very card the hold exists to
    // keep on screen (DOR-1411 review).
    const approvals = Array.from({ length: 7 }, (_unused, index) => buildApproval(index));
    renderList(approvals);

    act(() => holdDecidedApproval(approvals[0], 'granted'));

    expect(screen.getByText('Allowed once')).toBeInTheDocument();
    // Six still-waiting requests, plus the receipt. The receipt is extra, not
    // instead of one of them.
    expect(cardCount()).toBe(7);
  });

  it('counts only what is still waiting in the overflow line', () => {
    // The line is a promise about work left to do. With seven pending and one
    // answered there are six waiting — all six of them drawn — so there is
    // nothing more to see, and saying "1 more request is waiting" would be
    // false. Seeded defect: count `approvals.length` instead of the waiting
    // ones and this reds.
    const approvals = Array.from({ length: 7 }, (_unused, index) => buildApproval(index));
    renderList(approvals);

    act(() => holdDecidedApproval(approvals[0], 'granted'));

    expect(screen.queryByText(/more requests? (is|are) waiting/)).not.toBeInTheDocument();
  });

  it('still reports genuine overflow while a receipt is up', () => {
    // The other direction, so the fix above is not simply "never say anything".
    // Eight pending, one answered: seven waiting, six drawn, one really hidden.
    const approvals = Array.from({ length: 8 }, (_unused, index) => buildApproval(index));
    renderList(approvals);

    act(() => holdDecidedApproval(approvals[0], 'granted'));

    expect(
      screen.getByText('1 more request is waiting. Answer one to see it.')
    ).toBeInTheDocument();
  });
});

describe('ApprovalList’s focus after an answer', () => {
  const ATTENDED = { answerNeedsStepUp: false };
  const HOOK: Partial<PendingApproval> = {
    ...ATTENDED,
    capabilityId: 'harness.project_hooks',
    capabilityTitle: 'Run hooks',
    packageLabel: 'lunar-hooks',
    detail: `Package: "lunar-hooks"\nWorking directory: "/workspaces/cedar"\n\nHook 1\nEvent: "Stop"\nMatcher: null\nCommand: "node ./end.mjs"\n\nFile: "hooks/end.mjs"\nFingerprint: "${'a'.repeat(64)}"`,
  };
  const SECOND = [
    { kind: 'a card', second: ATTENDED, name: 'Uninstall package 1', allow: 'Allow' },
    {
      kind: 'a hook card',
      second: HOOK,
      name: 'lunar-hooks wants to run code on this computer',
      allow: 'Allow this hook',
    },
  ];

  /** Two waiting cards, with the keyboard on one of the first card's answers. */
  async function onFirstAnswer(second: Partial<PendingApproval>, answer: string) {
    const user = userEvent.setup();
    const transport = createMockTransport();
    renderList([buildApproval(0, ATTENDED), buildApproval(1, second)], transport);
    const first = screen.getByRole('group', { name: 'Uninstall package 0' });
    const button = within(first).getByRole('button', { name: answer });
    // The answers can't be used until the card has settled.
    await waitFor(() => expect(button.closest('.invisible')).toBeNull());
    button.focus();
    return { user, transport };
  }

  it.each(SECOND)('goes to $kind, one Tab stop or more before its Allow', async (next) => {
    const { user, transport } = await onFirstAnswer(next.second, 'Allow');
    await user.keyboard('{Enter}');
    const card = screen.getByRole('group', { name: next.name });
    await waitFor(() => expect(card).toHaveFocus());
    const allow = within(card).getByRole('button', { name: next.allow });
    for (let tabs = 0; tabs < 5 && document.activeElement !== allow; tabs += 1) await user.tab();
    expect(allow).toHaveFocus();
    expect(transport.grantApproval).toHaveBeenCalledOnce();
  });

  it.each(SECOND)('Enter on $kind itself does nothing', async (next) => {
    const { user, transport } = await onFirstAnswer(next.second, 'Don’t allow');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByRole('group', { name: next.name })).toHaveFocus());
    await user.keyboard('{Enter}');
    expect(transport.denyApproval).toHaveBeenCalledOnce();
    expect(transport.grantApproval).not.toHaveBeenCalled();
  });

  it('goes back to a card the person skipped', async () => {
    await onFirstAnswer(ATTENDED, 'Allow');
    const user = userEvent.setup();
    const last = screen.getByRole('group', { name: 'Uninstall package 1' });
    within(last).getByRole('button', { name: 'Allow' }).focus();
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(screen.getByRole('group', { name: 'Uninstall package 0' })).toHaveFocus()
    );
  });

  it('goes to the panel after the last card, because the list leaves with it', async () => {
    const user = userEvent.setup();
    renderList([buildApproval(0, ATTENDED)], createMockTransport(), true);
    const button = screen.getByRole('button', { name: 'Allow' });
    await waitFor(() => expect(button.closest('.invisible')).toBeNull());
    button.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveFocus());
  });

  it.each(SECOND)('one press of Enter is one answer on $kind', async (next) => {
    await onFirstAnswer(next.second, 'Allow');
    const card = screen.getByRole('group', { name: next.name });
    for (const button of within(card).getAllByRole('button', { name: /^(Allow|D)/ })) {
      // The test keyboard doesn't mark a held key, so the events are sent by hand; `false` means
      // skipped.
      expect(fireEvent.keyDown(button, { key: 'Enter', repeat: true })).toBe(false);
      expect(fireEvent.keyDown(button, { key: 'Enter' })).toBe(true);
    }
  });
});

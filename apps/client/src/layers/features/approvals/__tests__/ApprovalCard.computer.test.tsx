/**
 * The requester row of an approval card (DOR-5711): one shape per width, never
 * one that depends on a name. On a phone, who asked on one line and the time on
 * the next; from md up, one line, where only who asked is cut. A long computer
 * name is cut at the end and shown whole on hover.
 *
 * jsdom does no layout, so this pins the classes that give each shape; the
 * screenshots in the PR show the layout itself at desktop and 390px.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { buildApproval, installApprovalCardSuite, renderCard } from './ApprovalCard.fixtures';

installApprovalCardSuite();

const LONG = 'Basement build box in the back office, by the old laser printer';

/** The row, and the group that holds the time. */
function rowOf(container: HTMLElement) {
  const row = container.querySelector('[data-slot="approval-requester-row"]');
  return { row, time: row?.children[1] };
}

describe('the requester row of an approval card', () => {
  it('stacks on a phone and is one line from md up, the same for every card', () => {
    for (const approval of [buildApproval(), buildApproval({ requestedVia: LONG })]) {
      const { container, unmount } = renderCard(approval);
      const { row, time } = rowOf(container);
      expect(row).toHaveClass('flex-col', 'md:flex-row');
      expect(row).not.toHaveClass('flex-wrap');
      // The time never gives way; who asked does.
      expect(time).toHaveTextContent(/left/);
      expect(time).toHaveClass('shrink-0');
      unmount();
    }
  });

  it('cuts a long computer name at the end and keeps it whole on hover', () => {
    const { container } = renderCard(buildApproval({ requestedVia: LONG }));
    const computer = container.querySelector('[data-slot="requesting-agent-computer"]');
    expect(computer).toHaveClass('min-w-0', 'truncate');
    expect(computer).toHaveAttribute('title', LONG);
    // Who asked never spills past the card.
    expect(rowOf(container).row?.children[0]).toHaveClass('max-w-full');
  });
});

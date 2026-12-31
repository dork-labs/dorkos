/**
 * A card whose Allow covers the rest of the agent's turn: it says so from the first draw, only
 * where Allow is offered, and stops saying it once that turn is over, without moving an answer.
 *
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { WHOLE_TURN_YES_NOTE } from '@dorkos/shared/approval-schemas';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { buildApproval, installApprovalCardSuite, renderCard } from './ApprovalCard.fixtures';

installApprovalCardSuite();

const LINE =
  'Allow covers all scout’s issue and comment changes until it finishes or gets a message.';
const card = buildApproval({
  capabilityId: 'connectors.execute_write',
  tier: 'act',
  requestedBy: '/agents/scout',
  markReason: { kind: 'team-write', why: 'unplaced-chain' },
  coversTurn: true,
});
const line = () => document.querySelector('[data-slot="approval-whole-turn-line"]');
const allow = () => screen.getByRole('button', { name: 'Allow' });
/** Press it as a key does: a tap counts only once the answers have been still (`useStillAnswers`). */
const press = (button: HTMLElement) => fireEvent.click(button, { detail: 0 });

describe('a card whose Allow covers the turn', () => {
  it('says so with its answers, on Allow too, and until when after it', async () => {
    renderCard(card);
    expect(line()).toHaveTextContent(LINE);
    await waitFor(() => expect(allow().closest('.invisible')).toBeNull());
    expect(allow()).toHaveAccessibleDescription(LINE);

    press(allow());
    expect(await screen.findByText('Allowed until scout finishes')).toBeInTheDocument();
    expect(line()).toBeNull();
    // Beside that receipt, the card's own deadline would read as when the yes runs out.
    expect(screen.queryByText(/left$/)).not.toBeInTheDocument();
  });

  it('says it once: the summary’s own sentence goes', () => {
    const { container } = renderCard({
      ...card,
      answerNeedsStepUp: true,
      summary: `Update an issue. ${WHOLE_TURN_YES_NOTE}`,
    });
    expect(container).toHaveTextContent('Update an issue.');
    expect(container).not.toHaveTextContent(WHOLE_TURN_YES_NOTE);
  });

  it('is not said where Allow isn’t offered', async () => {
    const read = await createMockTransport().getConfig();
    renderCard(card, { getConfig: vi.fn().mockResolvedValue({ ...read, callerRoute: 'lan' }) });
    expect(await screen.findByRole('button', { name: 'Deny' })).toBeInTheDocument();
    expect(line()).toBeNull();
  });

  it('goes quiet in place in a chat once the list says that turn is over', async () => {
    const { coversTurn: _over, ...later } = card;
    const list = vi.fn().mockResolvedValue({ approvals: [card] });
    const { transport } = renderCard(card, { listPendingApprovals: list }, true);
    await waitFor(() => expect(allow().closest('.invisible')).toBeNull());
    expect(line()).not.toHaveClass('invisible');

    list.mockResolvedValue({ approvals: [later] });
    await act(async () => void window.dispatchEvent(new Event('visibilitychange')));
    await waitFor(() => expect(line()).toHaveClass('invisible'));
    expect(allow()).not.toHaveAccessibleDescription();
    press(allow());
    await waitFor(() => expect(transport.grantApproval).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Allowed once')).toBeInTheDocument();
  });
});

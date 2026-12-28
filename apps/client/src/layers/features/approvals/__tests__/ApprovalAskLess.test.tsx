/**
 * "Ask less next time" on a card (spec `fewer-asks` §8.4): the changes are apart from the answers,
 * one press never saves, saving never answers the card, and each save can be taken back.
 *
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import type { ApprovalAskLess, ApprovalMarkOffer } from '@dorkos/shared/approval-schemas';
import type { Transport } from '@dorkos/shared/transport';
import { buildApproval, installApprovalCardSuite, renderCard } from './ApprovalCard.fixtures';

installApprovalCardSuite();

const REPO: ApprovalMarkOffer = {
  kind: 'trust-place',
  entry: {
    kind: 'connection',
    connectionId: 'conn-github',
    toolkit: 'github',
    scope: { kind: 'repo', value: 'acme/app' },
  },
  names: { app: 'GitHub', account: 'acme-dev' },
};
const OFF: ApprovalMarkOffer = {
  kind: 'outside-text-off',
  agentId: 'agent-scout',
  agentName: 'Scout',
};
const TRUST = 'Trust this source: acme/app in GitHub';

const TRUSTED = { changes: [], trustedSources: [], eventId: 'event-1' };

/** A card with these offers, and its panel opened. */
async function openPanel(askLess: ApprovalAskLess, overrides: Partial<Transport> = {}) {
  const user = userEvent.setup();
  const card = renderCard(
    buildApproval({
      markReason: { kind: 'reads', reads: [{ kind: 'app', app: 'GitHub' }], more: 0 },
      askLess,
    }),
    { addTrustedSource: vi.fn().mockResolvedValue(TRUSTED), ...overrides }
  );
  const trigger = await screen.findByRole('button', { name: 'Ask less next time' });
  await user.click(trigger);
  return {
    ...card,
    user,
    trigger,
    panel: screen.getByRole('group', { name: 'Ask less next time' }),
  };
}

describe('Ask less next time', () => {
  it('sits after the answers, closed, and is gone with no offers', () => {
    const { container, unmount } = renderCard(buildApproval({ askLess: { offers: [OFF] } }));
    const deny = container.querySelector('[data-slot="approval-deny"]')!;
    const strip = container.querySelector('[data-slot="approval-ask-less"]')!;
    expect(deny.compareDocumentPosition(strip)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.queryByRole('group', { name: 'Ask less next time' })).not.toBeInTheDocument();
    unmount();
    expect(
      renderCard(buildApproval()).container.querySelector('[data-slot="approval-ask-less"]')
    ).toBeNull();
  });

  it('asks first when the server won’t, then saves the exact entry and answers nothing', async () => {
    const { transport, user, panel } = await openPanel({ offers: [REPO, OFF] });
    expect(panel).toHaveTextContent('For next time. This won’t answer the request.');

    await user.click(within(panel).getByRole('button', { name: TRUST }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Trust acme/app in GitHub?' });
    expect(dialog).toHaveTextContent('Account: acme-dev');
    expect(dialog).toHaveTextContent('Outside collaborators can push to a repo too.');
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    expect(transport.addTrustedSource).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: 'Trust source' }));
    const saved = await within(panel).findByText('Saved');
    expect(transport.addTrustedSource).toHaveBeenCalledExactlyOnceWith({
      entry: REPO.kind === 'trust-place' && REPO.entry,
      surface: 'request-card',
    });
    await waitFor(() => expect(saved).toHaveFocus());
    expect(transport.grantApproval).not.toHaveBeenCalled();
    expect(transport.denyApproval).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /^Allow/ })).toBeEnabled();
  });

  it('Cancel saves nothing and brings the button back', async () => {
    const { transport, user, panel } = await openPanel({ offers: [REPO] });
    await user.click(within(panel).getByRole('button', { name: TRUST }));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(within(panel).getByRole('button', { name: TRUST })).toHaveFocus());
    expect(transport.addTrustedSource).not.toHaveBeenCalled();
    expect(within(panel).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('leaves the question to the server’s sheet when it has one, so it is asked once', async () => {
    const { transport, user, panel } = await openPanel({ offers: [REPO], sheetConfirms: true });
    await user.click(within(panel).getByRole('button', { name: TRUST }));
    expect(await within(panel).findByText('Saved')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(transport.addTrustedSource).toHaveBeenCalledOnce();
  });

  it('sets only that agent’s own setting, and Undo puts back what it had', async () => {
    const setAgentOutsideText = vi.fn().mockResolvedValue({
      changes: [
        {
          target: { kind: 'agent', agentId: 'agent-scout' },
          key: { kind: 'outside-text' },
          before: 'ask',
          after: 'off',
        },
      ],
    });
    const { user, panel } = await openPanel(
      { offers: [OFF], sheetConfirms: true },
      { setAgentOutsideText }
    );
    await user.click(
      within(panel).getByRole('button', { name: 'Don’t ask about outside text for Scout' })
    );
    await user.click(await within(panel).findByRole('button', { name: /^Undo/ }));
    expect(
      await within(panel).findByRole('button', { name: 'Don’t ask about outside text for Scout' })
    ).toHaveFocus();
    expect(setAgentOutsideText.mock.calls).toEqual([
      ['agent-scout', { stop: 'off', surface: 'request-card' }],
      ['agent-scout', { stop: 'ask', surface: 'undo' }],
    ]);
  });

  it('says when a save didn’t land, and lets it be tried again', async () => {
    const { user, panel } = await openPanel(
      { offers: [REPO], sheetConfirms: true },
      { addTrustedSource: vi.fn().mockRejectedValue(new Error('down')) }
    );
    await user.click(within(panel).getByRole('button', { name: TRUST }));
    expect(await within(panel).findByRole('alert')).toHaveTextContent(
      'Couldn’t save that. Nothing changed.'
    );
    expect(within(panel).getByRole('button', { name: TRUST })).toBeInTheDocument();
  });

  it('only says where to go on a device that can’t make the change', async () => {
    const { panel } = await openPanel({ offers: [], onlyAtThisComputer: true });
    expect(panel).toHaveTextContent('To ask less, use the computer running DorkOS.');
    expect(within(panel).queryByRole('button')).not.toBeInTheDocument();
  });

  it('Esc closes it, from inside or from its own button, and hands focus back', async () => {
    const { user, panel, trigger } = await openPanel({ offers: [REPO] });
    within(panel).getByRole('button', { name: TRUST }).focus();
    await user.keyboard('{Escape}');
    expect(panel).not.toBeVisible();
    expect(trigger).toHaveFocus();
    await user.click(trigger);
    await user.keyboard('{Escape}');
    expect(panel).not.toBeVisible();
    expect(trigger).toHaveFocus();
  });

  it('keeps Saved and its Undo when closed and opened again', async () => {
    const { user, panel, trigger } = await openPanel({ offers: [REPO], sheetConfirms: true });
    await user.click(within(panel).getByRole('button', { name: TRUST }));
    await within(panel).findByText('Saved');
    await user.click(trigger);
    await user.click(trigger);
    expect(within(panel).getByText('Saved')).toBeVisible();
    expect(within(panel).getByRole('button', { name: /^Undo/ })).toBeVisible();
  });

  it('saves a team with its name, for the trusted list to show', async () => {
    const entry = {
      kind: 'connection' as const,
      connectionId: 'conn-linear',
      toolkit: 'linear',
      scope: { kind: 'team' as const, value: '11111111-2222-4333-8444-555555555555' },
    };
    const names = { app: 'Linear', account: 'Acme workspace', place: 'Engineering' };
    const { transport, user, panel } = await openPanel({
      offers: [{ kind: 'trust-place', entry, names }],
      sheetConfirms: true,
    });
    await user.click(within(panel).getByRole('button', { name: /^Trust this source/ }));
    await within(panel).findByText('Saved');
    expect(transport.addTrustedSource).toHaveBeenCalledExactlyOnceWith({
      entry: { ...entry, scope: { ...entry.scope, label: 'Engineering' } },
      surface: 'request-card',
    });
  });

  it.each([
    ['dorkos-2', 'dorkos-2 still asks if it reads one you don’t trust.'],
    [undefined, 'This agent still asks if it reads one you don’t trust.'],
  ])('calls the agent %s by the name it was given', async (requestedBy, line) => {
    const user = userEvent.setup();
    renderCard(buildApproval({ requestedBy, askLess: { offers: [{ kind: 'trust-settings' }] } }));
    await user.click(await screen.findByRole('button', { name: 'Ask less next time' }));
    expect(screen.getByText(line)).toBeInTheDocument();
  });

  it('holds its place on a card that may still get it, so it never pushes the answers', async () => {
    // The live event carries no offers and doesn't say how this browser answers.
    const live = buildApproval({
      markReason: { kind: 'reads', reads: [{ kind: 'app', app: 'GitHub' }], more: 0 },
      answerNeedsStepUp: undefined,
    });
    const { container } = renderCard(live);
    const strip = container.querySelector('[data-slot="approval-ask-less"]');
    expect(strip).toHaveClass('invisible');
    expect(screen.queryByRole('button', { name: 'Ask less next time' })).not.toBeInTheDocument();
  });

  it('shows on a card that arrived live, once the person’s own list has it', async () => {
    // The live event carries no offers; the read after it does.
    const live = buildApproval({
      markReason: { kind: 'reads', reads: [{ kind: 'app', app: 'GitHub' }], more: 0 },
    });
    const listed = { ...live, askLess: { offers: [REPO] } };
    renderCard(
      live,
      { listPendingApprovals: vi.fn().mockResolvedValue({ approvals: [listed] }) },
      true
    );
    expect(await screen.findByRole('button', { name: 'Ask less next time' })).toBeInTheDocument();
  });
});

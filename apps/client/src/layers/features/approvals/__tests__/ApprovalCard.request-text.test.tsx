// @vitest-environment jsdom
/** The request text behind an action card: read with the card, and whole before a yes. */
import { describe, it, expect, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PendingApproval } from '@dorkos/shared/approval-schemas';
import { cannotAllowLine } from '../lib/card-rules';
import { buildApproval, installApprovalCardSuite, renderCard } from './ApprovalCard.fixtures';

installApprovalCardSuite();

const FIELDS = [
  { name: 'prompt', value: `${'Plan the week. '.repeat(40)}LAST-WORDS` },
  { name: 'tags', value: '[\n  "a",\n  "b",\n  "c"\n]' },
];
const stored = (overrides: Partial<PendingApproval> = {}) =>
  buildApproval({
    capabilityId: 'session.start',
    capabilityTitle: 'Start a chat',
    tier: 'act',
    summary: 'Start a chat, with prompt "Plan the week…" and tags 3 items',
    requestText: 'stored',
    ...overrides,
  });
const reads = (answer: unknown) => ({
  getApprovalFullDetail: vi.fn().mockResolvedValue(answer),
});
const box = (container: HTMLElement) => container.querySelector('[data-slot="approval-request"]');

/** Past the moment in which a press right after a move does nothing. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 450));

describe('the request text on an action card', () => {
  it('shows the request text on an action card', async () => {
    const { container, transport } = renderCard(
      stored(),
      reads({ kind: 'fields', fields: FIELDS })
    );
    await waitFor(() => expect(box(container)).not.toBeNull());
    expect(box(container)).toHaveTextContent('LAST-WORDS');
    expect([...box(container)!.querySelectorAll('dt')].map((dt) => dt.textContent)).toEqual([
      'prompt',
      'tags',
    ]);
    const allow = screen.getByRole('button', { name: 'Allow' });
    expect(allow).toBeEnabled();
    expect(
      box(container)!.compareDocumentPosition(allow) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    await settle();
    await userEvent.click(allow);
    await waitFor(() => expect(transport.grantApproval).toHaveBeenCalledTimes(1));
  });

  it('keeps Allow and Always allow off until the text is in', async () => {
    let arrive: (answer: unknown) => void = () => {};
    const pending = new Promise((resolve) => (arrive = resolve));
    renderCard(stored({ area: 'agents' as never, alwaysOffered: true }), {
      getApprovalFullDetail: vi.fn().mockReturnValue(pending),
    });
    expect(screen.getByText('Loading the request…')).toBeInTheDocument();
    // After a second the answers show, so a no never waits on the text.
    const allow = screen.getByRole('button', { name: 'Allow' });
    await waitFor(() => expect(allow.closest('.invisible')).toBeNull(), { timeout: 2_000 });
    expect(allow).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Always allow' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Don’t allow' })).toBeEnabled();
    arrive({ kind: 'fields', fields: FIELDS });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled());
  });

  it('waits a moment after the text lands, by button and by key', async () => {
    let arrive: (answer: unknown) => void = () => {};
    const pending = new Promise((resolve) => (arrive = resolve));
    const { container, transport } = renderCard(
      stored({ area: 'agents' as never, alwaysOffered: true }),
      { getApprovalFullDetail: vi.fn().mockReturnValue(pending) }
    );
    const allow = screen.getByRole('button', { name: 'Allow', hidden: true });
    // The class says whether the answers show; jsdom has no styles to read it from.
    await waitFor(() => expect(allow.closest('.invisible')).toBeNull(), { timeout: 2_000 });
    arrive({ kind: 'fields', fields: FIELDS });
    await waitFor(() => expect(box(container)).not.toBeNull());
    expect(allow).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Always allow' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Don’t allow' })).toBeEnabled();
    allow.focus();
    await userEvent.keyboard('{Enter}');
    await userEvent.click(allow);
    expect(transport.grantApproval).not.toHaveBeenCalled();
    await waitFor(() => expect(allow).toBeEnabled());
    await userEvent.click(allow);
    await waitFor(() => expect(transport.grantApproval).toHaveBeenCalledTimes(1));
  });

  it('says a shortened argument only until the whole one is in', async () => {
    let arrive: (answer: unknown) => void = () => {};
    const pending = new Promise((resolve) => (arrive = resolve));
    const { container } = renderCard(
      stored({
        summary:
          '"Scout" wants to run "Start a chat" with prompt: "Plan the week.…", tags: 3 items',
      }),
      { getApprovalFullDetail: vi.fn().mockReturnValue(pending) }
    );
    expect(screen.getByText(/tags: 3 items/)).toBeInTheDocument();
    arrive({ kind: 'fields', fields: FIELDS });
    await waitFor(() => expect(box(container)).not.toBeNull());
    expect(screen.queryByText(/tags: 3 items/)).toBeNull();
  });

  it('offers another try when the text does not load', async () => {
    const read = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ kind: 'fields', fields: FIELDS });
    const { container } = renderCard(stored(), { getApprovalFullDetail: read });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The request didn’t load, so you can’t allow it yet.'
    );
    expect(screen.getByRole('button', { name: 'Allow' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(box(container)).toHaveTextContent('LAST-WORDS'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled());
  });

  it.each([
    ['no parts', { kind: 'fields', fields: [] }],
    ['plain text', { kind: 'text', text: 'Something else' }],
  ])('treats an answer with %s as not loaded', async (_what, answer) => {
    renderCard(stored(), reads(answer));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeDisabled();
  });

  it.each([
    ['too-long', 'This request is too long to show here. Don’t allow it. Ask for smaller steps.'],
    [
      'missing',
      'This request’s details didn’t reach DorkOS. Don’t allow it. Ask the agent to try again.',
    ],
    [undefined, 'This request can’t be shown in full. Don’t allow it. Ask the agent to try again.'],
  ] as const)('says why a card with %s text can only be declined', (requestText, line) => {
    const { transport } = renderCard(stored({ requestText, cannotAllow: true }));
    expect(screen.getByText(line)).toBeInTheDocument();
    // It keeps its own name: only a package card says it wants to run commands.
    expect(screen.getByText('Start a chat')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Don’t allow' })).toBeInTheDocument();
    expect(transport.getApprovalFullDetail).not.toHaveBeenCalled();
  });

  it.each([
    [
      "Don't allow",
      {},
      'This request can’t be shown in full. Don’t allow it. Ask the agent to try again.',
    ],
    ['Deny', {}, 'This request can’t be shown in full. Deny it and ask the agent to try again.'],
    [
      'Deny',
      { packageLabel: 'acme-tools' },
      'This request can’t be shown in full. Decline it. DorkOS asks again in a new request.',
    ],
  ] as const)('names its own button, %s, when it has no request text', (refuse, over, line) => {
    const card = stored({ requestText: undefined, cannotAllow: true, ...over });
    expect(cannotAllowLine(card, refuse)).toBe(line);
  });

  it('reads nothing more for a request that is on the card', () => {
    const { transport } = renderCard(stored({ requestText: 'on-card' }));
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
    expect(transport.getApprovalFullDetail).not.toHaveBeenCalled();
  });

  it('draws a detail once when the request text holds it', async () => {
    const { container } = renderCard(
      stored({ detail: `${FIELDS[0]!.value.slice(0, 80)}…` }),
      reads({ kind: 'fields', fields: FIELDS })
    );
    await waitFor(() => expect(box(container)).not.toBeNull());
    expect(container.querySelector('[data-slot="approval-detail"]')).toBeNull();
  });

  it('keeps a detail the request text does not hold', async () => {
    const { container } = renderCard(
      stored({ detail: 'theme: light to dark' }),
      reads({ kind: 'fields', fields: FIELDS })
    );
    await waitFor(() => expect(box(container)).not.toBeNull());
    expect(container.querySelector('[data-slot="approval-detail"]')).toHaveTextContent(
      'theme: light to dark'
    );
  });
});

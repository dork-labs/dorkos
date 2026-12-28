/**
 * Once a card can be answered, nothing that loads late changes what is drawn above its answers, so
 * a press aimed at one answer never lands on another. jsdom has no layout, so these hold the
 * words and the answers still; a browser run measures the pixels.
 *
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import type { PendingApproval } from '@dorkos/shared/approval-schemas';
import type { Transport } from '@dorkos/shared/transport';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { buildApproval, installApprovalCardSuite, renderCard } from './ApprovalCard.fixtures';
import { pressAnswer } from '@/test-helpers/press-answer';

installApprovalCardSuite();

type Reason = NonNullable<PendingApproval['markReason']>;
/** The chat's copy: kinds alone. */
const KINDS: Reason = {
  kind: 'reads',
  reads: [{ kind: 'website' }, { kind: 'code-host' }],
  more: 1,
};
/** The person's own copy: longer words, which take another line on a phone. */
const NAMES: Reason = {
  kind: 'reads',
  reads: [
    { kind: 'website', host: 'a-very-long-name-for-one-site.staging.eu.example.com' },
    { kind: 'code-host', host: 'github.com', repo: 'acme/app' },
  ],
  more: 1,
};
const inChat = buildApproval({ markReason: KINDS });
const listed = { approvals: [{ ...inChat, markReason: NAMES }] };

/** A promise answered by hand, for something that loads late. */
function late<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

const deny = () => screen.getByRole('button', { name: /^(Don’t allow|Deny)$/ });
/** Whether a person can press the answers: they are drawn, not only given their place. */
const answerable = () => deny().closest('.invisible') === null;
/** Everything drawn above or among the answers. */
const drawn = (container: HTMLElement) =>
  container.querySelector('[data-slot="approval-card"]')?.textContent;

describe('a card that can be answered holds still', () => {
  it('waits for a chat’s late names, then sends the answer that was pressed', async () => {
    const list = late<typeof listed>();
    const { container, transport } = renderCard(
      inChat,
      { listPendingApprovals: () => list.promise },
      true
    );
    await act(async () => {});
    expect(answerable()).toBe(false);

    await act(async () => list.resolve(listed));
    await waitFor(() => expect(answerable()).toBe(true));
    expect(drawn(container)).toContain('staging.eu.example.com');

    await pressAnswer(deny());
    expect(transport.denyApproval).toHaveBeenCalledTimes(1);
    expect(transport.grantApproval).not.toHaveBeenCalled();
  });

  it('goes without names after a second, and never swaps them in', async () => {
    const list = late<typeof listed>();
    const { container } = renderCard(inChat, { listPendingApprovals: () => list.promise }, true);
    await waitFor(() => expect(answerable()).toBe(true), { timeout: 3_000 });
    const before = drawn(container);
    expect(before).toContain('a website, a code host and 1 more');

    await act(async () => list.resolve(listed));
    await act(async () => {});
    expect(drawn(container)).toBe(before);
  });

  it('goes without names when the list can’t be read', async () => {
    const list = late<typeof listed>();
    renderCard(inChat, { listPendingApprovals: () => list.promise }, true);
    await act(async () => list.reject(new Error('list failed')));
    await waitFor(() => expect(answerable()).toBe(true));
  });

  it('waits to learn what this browser may answer, and from where', async () => {
    const config = late<Awaited<ReturnType<Transport['getConfig']>>>();
    const neutral = buildApproval({ answerNeedsStepUp: undefined });
    renderCard(neutral, { getConfig: vi.fn(() => config.promise) });
    await act(async () => {});
    expect(answerable()).toBe(false);

    const read = await createMockTransport().getConfig();
    await act(async () => config.resolve({ ...read, callerRoute: 'lan' }));
    await waitFor(() => expect(answerable()).toBe(true));
    // From the network, Allow is not one of the answers.
    expect(screen.queryByRole('button', { name: 'Allow' })).not.toBeInTheDocument();
  });

  it('is answerable once that read fails', async () => {
    renderCard(buildApproval(), { getConfig: vi.fn().mockRejectedValue(new Error('no config')) });
    await waitFor(() => expect(answerable()).toBe(true));
  });
});

describe('a held message in a chat', () => {
  const WORDS = 'The offer letter goes out on Friday.';
  const held = buildApproval({ capabilityId: 'rooms.post', detailWithheld: true });
  const { detailWithheld: _left, ...own } = held;
  const mine = { approvals: [{ ...own, detail: WORDS }] };

  it('waits for the words, then shows them all before it can be answered', async () => {
    const list = late<typeof mine>();
    const { container } = renderCard(held, { listPendingApprovals: () => list.promise }, true);
    await act(async () => {});
    expect(answerable()).toBe(false);

    await act(async () => list.resolve(mine));
    await waitFor(() => expect(answerable()).toBe(true));
    expect(drawn(container)).toContain(WORDS);
    expect(drawn(container)).not.toContain('isn’t here');
  });

  it('can only be denied when the list can’t be read, and says where the words are', async () => {
    const list = late<typeof mine>();
    const { container } = renderCard(held, { listPendingApprovals: () => list.promise }, true);
    await act(async () => list.reject(new Error('list failed')));
    await waitFor(() => expect(answerable()).toBe(true));
    expect(screen.queryByRole('button', { name: /^(Allow|Always allow)/ })).toBeNull();
    expect(drawn(container)).toContain(
      'The message isn’t here. To allow it, open this under Needs you.'
    );
  });
});

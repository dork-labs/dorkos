/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import type { PendingApproval } from '@dorkos/shared/approval-schemas';
import { TransportProvider } from '@/layers/shared/model';
import { ApprovalCard } from '../ui/ApprovalCard';
import { DeclinedHookReviews } from '../ui/DeclinedHookReviews';
import { discardSettlingApprovals } from '../model/settling-approvals';
import { pressAnswer } from '@/test-helpers/press-answer';

const hash = 'a'.repeat(64);
const directory = '/workspaces/' + 'cedar-'.repeat(30);
const command = '   echo 40 spaces' + ' '.repeat(40) + 'tail   ';
const detail = `Package: "lunar-hooks"\nWorking directory: "${directory}"\n\nHook 1\nEvent: "PostToolUse"\nMatcher: "Bash|Write"\nCommand: "${command}"\n\nHook 2\nEvent: "Stop"\nMatcher: null\nCommand: "node ./end.mjs"\n\nFile: "hooks/end.mjs"\nFingerprint: "${hash}"`;
const approval: PendingApproval = {
  approvalId: 'hook-review',
  capabilityId: 'harness.project_hooks',
  capabilityTitle: 'Run hooks',
  summary: 'Review 2 hooks before this package can run them.',
  detail,
  packageLabel: 'lunar-hooks',
  tier: 'destructive',
  requestedBy: 'Atlas',
  hasAgentPath: true,
  area: 'packages',
  alwaysOffered: false,
  requestedAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 119 * 60000).toISOString(),
};
function mount(card = approval, history = false, overrides = {}) {
  const transport = createMockTransport(overrides);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>
        {history ? <DeclinedHookReviews enabled /> : <ApprovalCard approval={card} />}
      </TransportProvider>
    </QueryClientProvider>
  );
  return { ...view, transport };
}
/**
 * Wait until the card has moved focus to its title, which it does a frame after it opens. A key
 * pressed before that can land on the title instead of the answer.
 */
async function titleFocused() {
  await waitFor(() =>
    expect(
      screen.getByRole('heading', { name: 'lunar-hooks wants to run code on this computer' })
    ).toHaveFocus()
  );
}
afterEach(() => {
  cleanup();
  discardSettlingApprovals();
  vi.restoreAllMocks();
});
describe('complete hook review', () => {
  it('keeps count and exact answers outside the one body scroll, and focuses the title', async () => {
    const { container } = mount();
    const title = screen.getByRole('heading', {
      name: 'lunar-hooks wants to run code on this computer',
    });
    await waitFor(() => expect(title).toHaveFocus());
    expect(screen.getByText('2 hooks')).toBeVisible();
    expect(screen.getByText('Asked by Atlas')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Allow these 2 hooks' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Decline' })).toBeVisible();
    expect(screen.queryByText('Cannot be undone')).toBeNull();
    const body = screen.getByRole('region', { name: 'Hook details' });
    expect(body).not.toContainElement(title);
    expect(body).not.toContainElement(screen.getByRole('button', { name: 'Allow these 2 hooks' }));
    expect(body).toHaveTextContent(directory);
    expect(body).toHaveTextContent(hash);
    expect(body).toHaveTextContent('"Bash|Write"');
    expect(body).toHaveTextContent('Files these commands load can change without asking again.');
    expect(container.querySelectorAll('[data-slot="hook-block"]')).toHaveLength(2);
  });
  it('styles only actual padding at the beginning, middle and end as accessible chips', () => {
    mount();
    expect(screen.getAllByRole('img', { name: '3 spaces' })).toHaveLength(2);
    expect(screen.getByRole('img', { name: '40 spaces' })).toHaveAttribute(
      'data-slot',
      'hook-space-token'
    );
    expect(screen.getAllByRole('img')).toHaveLength(3);
    expect(screen.getByText(/echo 40 spaces/)).not.toHaveAttribute('data-slot', 'hook-space-token');
  });
  it('uses unknown prototype-like event names as plain headings', () => {
    mount({ ...approval, detail: detail.replace('"PostToolUse"', '"__proto__"') });
    expect(screen.getByRole('heading', { name: '__proto__' })).toBeVisible();
    expect(screen.queryByText('Event')).toBeNull();
  });

  it('shows literal quotes and backslashes while marking actual controls visibly', () => {
    const raw = 'node "C:\\cedar\\guard.mjs"\n--label "quoted"\u202E\u0000 literal \\n';
    const encoded = JSON.stringify(raw);
    mount({ ...approval, detail: detail.replace(`Command: "${command}"`, `Command: ${encoded}`) });
    const row = screen.getByRole('region', { name: 'Hook details' });
    expect(row).toHaveTextContent('node "C:\\cedar\\guard.mjs"');
    expect(screen.getByRole('img', { name: 'line break' })).toHaveTextContent('line break');
    expect(screen.getByRole('img', { name: 'right-to-left override' })).toHaveTextContent(
      'right-to-left override'
    );
    expect(screen.getByRole('img', { name: 'null character' })).toHaveTextContent('null character');
    expect(row).not.toHaveTextContent('\\"');
    expect(row.textContent).not.toContain('\u202E');
    expect(row.textContent).not.toContain('\u0000');
    expect(row.textContent).toContain('literal \\n');
    expect(screen.getAllByRole('img', { name: 'line break' })).toHaveLength(1);
  });
  it('distinguishes real line breaks, typed backslash-n, raw quotes and typed backslash-quotes', () => {
    const raw = 'echo "quoted" literal \\n and \\"typed\\"\nnext\t\r';
    mount({
      ...approval,
      detail: detail.replace(`Command: "${command}"`, `Command: ${JSON.stringify(raw)}`),
    });
    const newline = screen.getByRole('img', { name: 'line break' });
    expect(newline.nextElementSibling?.tagName).toBe('BR');
    const value = newline.closest('dd')!;
    expect(value.textContent).toContain('echo "quoted" literal \\n and \\"typed\\"');
    expect(value.querySelectorAll('br')).toHaveLength(1);
    expect(screen.getByRole('img', { name: 'tab' })).toBeVisible();
    expect(screen.getByRole('img', { name: 'carriage return' })).toBeVisible();
    expect(value.textContent).not.toContain('\t');
    expect(value.textContent).not.toContain('\r');
  });

  it('keeps a newline followed by a fake Runs in clause inside its one command', () => {
    const raw = 'echo safe\nRuns in: /somewhere';
    const { container } = mount({
      ...approval,
      detail: detail.replace(`Command: "${command}"`, `Command: ${JSON.stringify(raw)}`),
    });
    const chip = screen.getByRole('img', { name: 'line break' });
    expect(chip.nextElementSibling?.tagName).toBe('BR');
    expect(chip.closest('dd')).toHaveTextContent('Runs in: /somewhere');
    expect(container.querySelectorAll('[data-slot="hook-block"]')).toHaveLength(2);
    expect(screen.getAllByText('Runs in', { exact: true })).toHaveLength(2);
    expect(screen.getByText('2 hooks', { exact: true })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Allow these 2 hooks' })).toBeVisible();
  });

  it('shows decoded paths and fingerprints, keeps matchers quoted, and omits absent matches', () => {
    mount();
    expect(screen.getAllByText(directory, { exact: true })).toHaveLength(2);
    expect(screen.getByText('hooks/end.mjs', { exact: true })).toBeVisible();
    expect(screen.getByText(hash, { exact: true })).toBeVisible();
    expect(screen.getByText('"Bash|Write"', { exact: true })).toBeVisible();
    expect(screen.getAllByText('Matches', { exact: true })).toHaveLength(1);
    expect(screen.queryByText('null', { exact: true })).toBeNull();
  });
  it('refuses to display a yes when an encoded value is not a JSON string', () => {
    mount({ ...approval, detail: detail.replace(`Command: "${command}"`, 'Command: 42') });
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Decline' })).toBeVisible();
  });

  it('has a singular button and sends a one-time yes', async () => {
    const { transport } = mount({
      ...approval,
      detail: detail.replace(/\n\nHook 2[\s\S]*?\n\nFile:/u, '\n\nFile:'),
    });
    await titleFocused();
    await pressAnswer(screen.getByRole('button', { name: 'Allow this hook' }));
    expect(transport.grantApproval).toHaveBeenCalledWith('hook-review', undefined);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('Hooks allowed')).toBeVisible();
  });
  it('declines incomplete cards without revealing a command fragment', async () => {
    const { transport } = mount({ ...approval, cannotAllow: true });
    expect(screen.queryByRole('region')).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.queryByText(/echo 40 spaces/)).toBeNull();
    await titleFocused();
    await pressAnswer(screen.getByRole('button', { name: 'Decline' }));
    expect(transport.denyApproval).toHaveBeenCalled();
  });
  it.each([
    [
      undefined,
      'This request can’t be shown in full. Decline it, then choose Ask again in the Inbox.',
    ],
    ['on-card', "This request can't be shown in full, so it can't be allowed yet."],
  ] as const)('says what to do with a card whose request text is %s', (requestText, line) => {
    mount({ ...approval, requestText, cannotAllow: true });
    expect(screen.getByText(line)).toBeVisible();
  });
  it('never offers a yes when a detail cannot be read as the whole server format', () => {
    mount({ ...approval, detail: `${detail}\nunexpected line` });
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Decline' })).toBeVisible();
  });
});
describe('individual declined hook recovery', () => {
  it('shows the incomplete outcome and asks again for this row only', async () => {
    const { transport } = mount(approval, true, {
      listDeclinedHookApprovals: vi.fn().mockResolvedValue({
        approvals: [
          {
            approval,
            declineKind: 'incomplete',
            canAskAgain: true,
            reviewPending: false,
            askedAgain: false,
          },
        ],
      }),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Ask again' }));
    expect(screen.getByText('lunar-hooks’s hooks are off')).toBeVisible();
    expect(
      screen.getByText("You declined a request that couldn't be shown in full.")
    ).toBeVisible();
    expect(transport.askAgainHookApproval).toHaveBeenCalledWith('hook-review');
    expect(transport.grantApproval).not.toHaveBeenCalled();
  });
  it('keeps the old refusal and explains the pending review instead of offering another re-ask', async () => {
    mount(approval, true, {
      listDeclinedHookApprovals: vi.fn().mockResolvedValue({
        approvals: [
          {
            approval,
            declineKind: 'refused',
            canAskAgain: false,
            reviewPending: true,
            askedAgain: true,
          },
        ],
      }),
    });
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Hooks stay off until you allow them.'
    );
    expect(screen.queryByRole('button')).toBeNull();
  });
});

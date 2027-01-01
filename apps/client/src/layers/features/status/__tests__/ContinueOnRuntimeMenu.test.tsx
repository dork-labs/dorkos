// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { createTestQueryClient } from '@dorkos/test-utils/react-helpers';
import { expect, it, vi } from 'vitest';
import { TransportProvider } from '@/layers/shared/model';
import { ContinueOnRuntimeMenu } from '../ui/runtime-move/ContinueOnRuntimeMenu';

const navigate = vi.fn();
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useRouter: () => ({
    state: { location: { pathname: '/session', search: { session: 'first' } } },
  }),
  useNavigate: () => navigate,
}));

it('keeps the runtime confirmation open during the request and allows dismissal after refusal', async () => {
  const user = userEvent.setup();
  const transport = createMockTransport();
  vi.mocked(transport.getRuntimeMoveTargets).mockResolvedValue([
    { runtime: 'doe', available: true },
  ]);
  let refuse!: () => void;
  const pending = new Promise<never>((_, reject) => {
    refuse = () => reject(new Error('The chat moved.'));
  });
  vi.mocked(transport.continueOnRuntime).mockReturnValue(pending);
  const view = render(
    <QueryClientProvider client={createTestQueryClient()}>
      <TransportProvider transport={transport}>
        <ContinueOnRuntimeMenu sessionId="first" runtime="claude-code">
          Claude Code
        </ContinueOnRuntimeMenu>
      </TransportProvider>
    </QueryClientProvider>
  );
  await user.click(screen.getByTestId('runtime-move-trigger'));
  await user.click(await screen.findByText('DorkOS'));
  await user.click(await screen.findByRole('button', { name: 'Start new chat' }));
  await screen.findByText('Starting…');
  const cancel = screen.getByRole('button', { name: 'Cancel' });
  expect(cancel.hasAttribute('disabled')).toBe(true);
  await user.click(cancel);
  await user.keyboard('{Escape}');
  expect(screen.getByRole('alertdialog')).toBeTruthy();
  expect(transport.continueOnRuntime).toHaveBeenCalledTimes(1);
  refuse();
  await screen.findByText('The chat moved.');
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(navigate).not.toHaveBeenCalled();
  view.unmount();
});

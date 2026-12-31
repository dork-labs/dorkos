// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { SystemRequirements } from '@dorkos/shared/agent-runtime';
import type { NotificationDTO } from '@dorkos/shared/notification-schemas';
import type { ServerConfig } from '@dorkos/shared/types';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { EventStreamProvider, TransportProvider } from '@/layers/shared/model';
import { RuntimeCard } from '../RuntimeCard';

afterEach(cleanup);

/** Both runtimes connected, as far as the fingerprint check can see. */
const READY = {
  runtimes: {
    'claude-code': { state: 'ready', dependencies: [] },
    codex: { state: 'ready', dependencies: [] },
    opencode: { state: 'ready', dependencies: [] },
  },
} as unknown as SystemRequirements;

/** A card for `type`, with a standing sign-in failure for each subject. */
async function renderCard(type: string, failed: string[], account = '/home/ada/.claude') {
  const transport = createMockTransport();
  const config = await transport.getConfig();
  const claudeCode = { accounts: [], resolvedAccount: account, inherited: true };
  vi.mocked(transport.getConfig).mockResolvedValue({
    ...config,
    claudeCode,
  } as unknown as ServerConfig);
  vi.mocked(transport.checkRequirements).mockResolvedValue(READY);
  const notifications = failed.map((id) => ({
    id: `n-${id}`,
    kind: 'signin.required',
    subject: { type: 'runtime', id },
    createdAt: '2026-12-30T10:00:00.000Z',
    outcome: null,
  })) as unknown as NotificationDTO[];
  vi.mocked(transport.listNotifications).mockResolvedValue({
    notifications,
    nextCursor: null,
    unreadCount: 0,
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>
        <EventStreamProvider>
          <RuntimeCard
            type={type}
            isDefault={false}
            trustStop={null}
            globalStop="ask"
            onChangeTrustStop={vi.fn()}
            onMakeDefault={vi.fn()}
          />
        </EventStreamProvider>
      </TransportProvider>
    </QueryClientProvider>
  );
  return { client };
}

describe('RuntimeCard: a sign-in that failed', () => {
  it('says so in place of Ready when it is the sign-in new chats use', async () => {
    await renderCard('claude-code', ['claude-code:/home/ada/.claude']);

    expect(await screen.findByTestId('runtime-sign-in-broken-claude-code')).toBeInTheDocument();
    expect(screen.queryByTestId('runtime-ready-claude-code')).not.toBeInTheDocument();
  });

  it('knows the same folder when Settings holds it with a slash at the end', async () => {
    await renderCard('claude-code', ['claude-code:/home/ada/.claude'], '/home/ada/.claude/');

    expect(await screen.findByTestId('runtime-sign-in-broken-claude-code')).toBeInTheDocument();
  });

  it('counts a failure that names no account, on a runtime with one sign-in', async () => {
    await renderCard('codex', ['codex']);

    expect(await screen.findByTestId('runtime-sign-in-broken-codex')).toBeInTheDocument();
  });

  it('gives OpenCode a way to fix it, with no DorkOS source to change from', async () => {
    await renderCard('opencode', ['opencode']);

    expect(await screen.findByTestId('runtime-change-opencode')).toHaveTextContent('Fix sign-in');
  });

  it('stays Ready when only another account or another runtime failed', async () => {
    const { client } = await renderCard('claude-code', [
      'claude-code:/home/ada/.claude-work',
      'codex',
    ]);

    expect(await screen.findByTestId('runtime-ready-claude-code')).toBeInTheDocument();
    await waitFor(() => expect(JSON.stringify(client.getQueriesData({}))).toContain('n-codex'));
    expect(screen.queryByTestId('runtime-sign-in-broken-claude-code')).not.toBeInTheDocument();
  });
});

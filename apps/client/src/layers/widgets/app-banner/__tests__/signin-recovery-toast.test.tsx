/**
 * @vitest-environment jsdom
 */
/**
 * The toast when a signed-out account is signed in again (DOR-3115): said once,
 * with who was waiting on it, and never for an account this window did not see
 * signed out.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { toast } from 'sonner';
import { createMockAccountUsage, createMockTransport } from '@dorkos/test-utils/mock-factories';
import { TransportProvider } from '@/layers/shared/model';
import { recoveryToastCopy } from '../lib/recovery-toast';
import { useSigninRecoveryToast } from '../model/use-signin-recovery-toast';

vi.mock('sonner', () => ({ toast: { success: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.mocked(toast.success).mockClear();
});

const WORK = '/accounts/work';
const SUBJECT = `claude-code:${WORK}`;

/** A window whose server says Work has these agents waiting on it. */
function mount(agentIds: string[]) {
  const transport = createMockTransport({
    getConfig: vi.fn().mockResolvedValue({
      claudeCode: {
        resolvedAccount: WORK,
        inherited: false,
        accounts: [
          {
            id: 'work',
            path: WORK,
            label: 'Work',
            color: '#aabbcc',
            colorIsDefault: true,
            isAccountRoot: true,
          },
        ],
      },
    }),
    getAccountUsage: vi.fn().mockResolvedValue({
      accounts: [createMockAccountUsage({ accountId: 'work', path: WORK })],
    }),
    getAccountWaits: vi.fn().mockResolvedValue({ accounts: [{ accountId: 'work', agentIds }] }),
    listMeshAgents: vi.fn().mockResolvedValue({
      agents: ['a-scribe', 'a-atlas', 'a-bolt', 'a-quill'].map((id) => ({ id, name: id })),
    }),
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>{children}</TransportProvider>
    </QueryClientProvider>
  );
  const hook = renderHook(
    ({ dead, byKey }: { dead: string[]; byKey?: string[] }) => useSigninRecoveryToast(dead, byKey),
    { wrapper, initialProps: { dead: [] } as { dead: string[]; byKey?: string[] } }
  );
  return { ...hook, transport };
}

/** Let the reads made while an account is out land. */
async function settle(transport: ReturnType<typeof createMockTransport>) {
  await waitFor(() => expect(transport.getAccountWaits).toHaveBeenCalled());
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

describe('the recovery toast', () => {
  it('says who picked up, once, when an account seen signed out is back', async () => {
    const { rerender, transport } = mount(['a-scribe', 'a-atlas', 'a-bolt', 'a-quill', 'a-gone']);
    rerender({ dead: [SUBJECT] });
    await settle(transport);
    await waitFor(() => expect(transport.listMeshAgents).toHaveBeenCalled());
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(toast.success).not.toHaveBeenCalled();

    rerender({ dead: [] });
    rerender({ dead: [] });
    // An agent the registry no longer lists is not counted.
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith('Work is signed in again', {
      description: '4 agents picked up where they stopped.',
    });
  });

  it('says nothing for an account nobody waited on', async () => {
    const { rerender, transport } = mount([]);
    rerender({ dead: [SUBJECT] });
    await settle(transport);
    rerender({ dead: [] });
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('says nothing when a saved API key ended the warning', async () => {
    const { rerender, transport } = mount(['a-scribe']);
    rerender({ dead: [SUBJECT] });
    await settle(transport);
    await waitFor(() => expect(transport.listMeshAgents).toHaveBeenCalled());
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    rerender({ dead: [], byKey: [SUBJECT] });
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('counts one agent in the singular', () => {
    expect(recoveryToastCopy('Spare', 1)).toEqual({
      title: 'Spare is signed in again',
      description: '1 agent picked up where it stopped.',
    });
  });
});

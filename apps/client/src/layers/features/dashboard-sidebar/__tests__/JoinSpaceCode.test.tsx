/** @vitest-environment jsdom */
/**
 * The Join dialog's code step, for a space whose approval page shows a code: the code is asked
 * for, accepted, wrong, used up, expired, or left untyped.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CommunityRefSchema } from '@dorkos/shared/community-adapter';
import type { CommunityConnectionDescriptor } from '@dorkos/shared/community-connections';
import type { Transport } from '@dorkos/shared/transport';
import { createMockTransport, withSpacesExperiment } from '@dorkos/test-utils/mock-factories';
import { invalidateCommunityAuthority } from '@/layers/shared/lib';
import { TransportProvider } from '@/layers/shared/model';
import {
  useCommunityApprovalStore,
  useCommunityApprovalWatcher,
} from '@/layers/entities/community';
import { ConnectCommunityDialog } from '../ui/context/ConnectCommunityDialog';

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

const waiting: CommunityConnectionDescriptor = {
  ref: CommunityRefSchema.parse('ref-a'),
  remoteCommunityId: 'remote-a',
  label: 'Night shift',
  pinnedOrigin: 'https://night.example',
  connectedHumanMemberId: null,
  status: 'pending',
  expiresAt: null,
  access: null,
  attention: null,
};

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
beforeEach(() => {
  vi.clearAllMocks();
  useCommunityApprovalStore.setState({ onScreen: null, ending: null, links: null });
});
afterEach(() => {
  cleanup();
  invalidateCommunityAuthority();
});

function Watcher() {
  useCommunityApprovalWatcher();
  return null;
}

/** Open the dialog on a connection whose space waits for its code. */
async function openCodeStep(overrides: Partial<Transport>) {
  const transport = withSpacesExperiment(
    createMockTransport({
      listCommunityConnections: vi.fn().mockResolvedValue([waiting]),
      pollCommunityConnection: vi
        .fn()
        .mockResolvedValue({ status: 'code-required', connection: waiting, codeTriesLeft: 5 }),
      ...overrides,
    })
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onOpenChange = vi.fn();
  const onConnected = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>
        <Watcher />
        <ConnectCommunityDialog
          request={{ ref: waiting.ref }}
          onOpenChange={onOpenChange}
          installName="Studio Mac"
          onConnected={onConnected}
        />
      </TransportProvider>
    </QueryClientProvider>
  );
  const field = await screen.findByLabelText<HTMLInputElement>('Code');
  return { transport, field, onOpenChange, onConnected, user: userEvent.setup() };
}

describe('Join a space: the code step', () => {
  it('takes the code however it is typed, then connects', async () => {
    const connected = { ...waiting, status: 'connected' as const };
    const listCommunityConnections = vi.fn().mockResolvedValue([waiting]);
    const submitCommunityConnectionCode = vi.fn(async () => {
      listCommunityConnections.mockResolvedValue([connected]);
      return { status: 'connected' as const, connection: connected };
    });
    const { field, user, onConnected } = await openCodeStep({
      listCommunityConnections,
      submitCommunityConnectionCode,
    });
    expect(
      screen.getByRole('heading', { name: 'Enter the code from Night shift' })
    ).toBeInTheDocument();
    expect(screen.getByText('https://night.example')).toBeInTheDocument();
    expect(field).toHaveFocus();

    await user.type(field, 'abcd 234');
    expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled();
    await user.type(field, '5');
    expect(field).toHaveValue('ABCD-2345');
    await user.keyboard('{Enter}');

    expect(submitCommunityConnectionCode).toHaveBeenCalledWith(waiting.ref, 'ABCD-2345');
    await waitFor(() => expect(onConnected).toHaveBeenCalledWith(waiting.ref));
  });

  it('keeps a wrong code selected and says how many tries are left', async () => {
    const { field, user } = await openCodeStep({
      submitCommunityConnectionCode: vi
        .fn()
        .mockResolvedValue({ status: 'wrong-code', connection: waiting, codeTriesLeft: 1 }),
    });
    await user.type(field, 'ABCD2345{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That code didn’t match. 1 try left.'
    );
    expect(field).toHaveFocus();
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 9]);
    // The next keystroke replaces it, and clears what was said about it.
    await user.keyboard('W');
    expect(field).toHaveValue('W');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each([
    ['too-many-tries', 'Too many wrong codes. Connect again to get a new one.'],
    ['expired', 'Approval for Night shift expired. Connect again to continue.'],
  ] as const)('goes back to the form when the answer is %s', async (status, message) => {
    const listCommunityConnections = vi.fn().mockResolvedValue([waiting]);
    const { field, user } = await openCodeStep({
      listCommunityConnections,
      submitCommunityConnectionCode: vi.fn(async () => {
        listCommunityConnections.mockResolvedValue([]);
        return { status, connection: null };
      }),
    });
    await user.type(field, 'ABCD2345{Enter}');
    expect(await screen.findByLabelText('Space address or invitation link')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(message);
  });

  it('keeps the code when it could not be checked', async () => {
    const { field, user } = await openCodeStep({
      submitCommunityConnectionCode: vi.fn().mockRejectedValue(new Error('offline')),
    });
    await user.type(field, 'ABCD2345{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Couldn’t check the code. Try again.'
    );
    expect(field).toHaveValue('ABCD-2345');
    expect(screen.getByRole('button', { name: 'Connect' })).toBeEnabled();
  });

  it('moves past the dash when it is deleted', async () => {
    const { field, user } = await openCodeStep({});
    await user.type(field, 'ABCD2345');
    await user.type(field, '{Backspace}', { initialSelectionStart: 5, initialSelectionEnd: 5 });
    expect(field).toHaveValue('ABCD-2345');
    expect(field.selectionStart).toBe(4);
  });

  it('ends the wait when the person chooses not to connect', async () => {
    const cancelCommunityConnection = vi.fn().mockResolvedValue(undefined);
    const { user, onOpenChange } = await openCodeStep({ cancelCommunityConnection });
    await user.click(screen.getByRole('button', { name: 'Don’t connect' }));
    expect(cancelCommunityConnection).toHaveBeenCalledWith(waiting.ref);
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(toast.success).toHaveBeenCalledWith('Night shift wasn’t connected.');
    expect(toast.info).not.toHaveBeenCalled();
  });
});

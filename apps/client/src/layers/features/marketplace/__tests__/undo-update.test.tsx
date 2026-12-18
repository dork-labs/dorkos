/**
 * @vitest-environment jsdom
 *
 * "Undo update" on an installed row (DOR-4852): offered with the version it
 * puts back, sent with exactly what the installed list showed, and the list
 * refreshed once it lands.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { InstalledPackage, RevertUpdateResult } from '@dorkos/shared/marketplace-schemas';
import type { Transport } from '@dorkos/shared/transport';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { TransportProvider } from '@/layers/shared/model';
import { finishActionStepUp, requestActionStepUp } from '@/layers/shared/lib';
import { marketplaceKeys } from '@/layers/entities/marketplace';
import { useRevertUpdateWithToast } from '../model/use-revert-update-with-toast';
import { UndoUpdateButton } from '../ui/InstalledRowParts';

const HASH = `sha256:${'a'.repeat(64)}`;

const FLOW: InstalledPackage = {
  name: 'flow',
  version: '1.4.0',
  type: 'plugin',
  installPath: '/home/kai/.dork/plugins/flow',
  undo: { version: '1.3.2', contentHash: HASH },
};

function setup(transport: Transport) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>{children}</TransportProvider>
    </QueryClientProvider>
  );
  return { queryClient, wrapper };
}

afterEach(cleanup);

describe('UndoUpdateButton', () => {
  it('names the version it puts back, and undoes on click', async () => {
    const onClick = vi.fn();
    render(<UndoUpdateButton undo={FLOW.undo!} undoing={false} label="Flow" onClick={onClick} />);

    const button = screen.getByRole('button', { name: 'Undo the update of Flow, back to 1.3.2' });
    expect(button).toHaveTextContent('Undo update');
    await userEvent.click(button);

    expect(onClick).toHaveBeenCalledOnce();
  });

  it('stays put and ignores clicks while it runs', async () => {
    const onClick = vi.fn();
    render(<UndoUpdateButton undo={FLOW.undo!} undoing label="Flow" onClick={onClick} />);

    const button = screen.getByRole('button', { name: 'Undoing the update of Flow' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(button);

    expect(onClick).not.toHaveBeenCalled();
  });
});

describe('useRevertUpdateWithToast', () => {
  it('sends exactly what the list showed, and refreshes the list once it lands', async () => {
    let land!: () => void;
    const revertMarketplaceUpdate = vi.fn(
      () =>
        new Promise<RevertUpdateResult>((resolve) => {
          land = () => resolve({ packageName: 'flow', version: '1.3.2', warnings: [] });
        })
    );
    const transport = createMockTransport({ revertMarketplaceUpdate });
    const { queryClient, wrapper } = setup(transport);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    const { result } = renderHook(() => useRevertUpdateWithToast(), { wrapper });
    act(() => result.current.undo(FLOW));

    await waitFor(() =>
      expect(revertMarketplaceUpdate).toHaveBeenCalledWith('flow', {
        installPath: FLOW.installPath,
        version: '1.3.2',
        contentHash: HASH,
      })
    );
    expect(result.current.isUndoing(FLOW)).toBe(true);
    expect(result.current.isUndoing({ ...FLOW, installPath: '/elsewhere' })).toBe(false);

    act(() => land());

    await waitFor(() => expect(result.current.isUndoing(FLOW)).toBe(false));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: marketplaceKeys.installed() });
  });

  it('leaves a row with nothing kept alone', () => {
    const transport = createMockTransport();
    const { wrapper } = setup(transport);

    const { result } = renderHook(() => useRevertUpdateWithToast(), { wrapper });
    act(() => result.current.undo({ ...FLOW, undo: undefined }));

    expect(transport.revertMarketplaceUpdate).not.toHaveBeenCalled();
  });
});

describe('undo behind "Confirm it’s you"', () => {
  const HELD = '01ARZ3NDEKTSV4RRFFQ69G5FAV';

  afterEach(() => {
    finishActionStepUp(HELD, { kind: 'not-confirmed' });
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  /** An undo whose request waits until the test settles it. */
  function pendingUndo() {
    let refuse!: (err: unknown) => void;
    const revertMarketplaceUpdate = vi.fn(
      () =>
        new Promise<RevertUpdateResult>((_resolve, reject) => {
          refuse = reject;
        })
    );
    const { wrapper } = setup(createMockTransport({ revertMarketplaceUpdate }));
    const { result } = renderHook(() => useRevertUpdateWithToast(), { wrapper });
    return { result, refuse: (err: unknown) => refuse(err) };
  }

  const notConfirmed = () =>
    Object.assign(new Error('Not confirmed. Nothing changed.'), { code: 'step_up_required' });

  it('shows no loading toast while the sheet asks, and no error toast when it closes', async () => {
    vi.useFakeTimers();
    const loading = vi.spyOn(toast, 'loading');
    const failed = vi.spyOn(toast, 'error');
    const { result, refuse } = pendingUndo();

    act(() => result.current.undo(FLOW));
    // The server holds it: the sheet opens before the loading toast would.
    void requestActionStepUp(HELD);
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(loading).not.toHaveBeenCalled();

    finishActionStepUp(HELD, { kind: 'not-confirmed' });
    await act(async () => refuse(notConfirmed()));

    expect(failed).not.toHaveBeenCalled();
  });

  it('takes the loading toast down when a sheet opens after it showed', async () => {
    vi.useFakeTimers();
    const loading = vi.spyOn(toast, 'loading');
    const dismissed = vi.spyOn(toast, 'dismiss');
    const { result } = pendingUndo();

    act(() => result.current.undo(FLOW));
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(loading).toHaveBeenCalledWith('Undoing the update of Flow…', {
      id: expect.stringMatching(/^undo-update-/),
    });

    act(() => void requestActionStepUp(HELD));

    expect(dismissed).toHaveBeenCalledWith(loading.mock.calls[0]![1]!.id);
  });

  it('shows the loading toast again once the person confirms and the undo still runs', async () => {
    vi.useFakeTimers();
    const loading = vi.spyOn(toast, 'loading');
    const { result } = pendingUndo();

    act(() => result.current.undo(FLOW));
    void requestActionStepUp(HELD);
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(loading).not.toHaveBeenCalled();

    act(() => finishActionStepUp(HELD, { kind: 'confirmed', status: 200, result: null }));
    await act(() => vi.advanceTimersByTimeAsync(500));

    expect(loading).toHaveBeenCalledWith('Undoing the update of Flow…', {
      id: expect.stringMatching(/^undo-update-/),
    });
  });

  it('shows the loading toast when nothing asks first', async () => {
    vi.useFakeTimers();
    const loading = vi.spyOn(toast, 'loading');
    const { result } = pendingUndo();

    act(() => result.current.undo(FLOW));
    await act(() => vi.advanceTimersByTimeAsync(500));

    expect(loading).toHaveBeenCalledWith('Undoing the update of Flow…', {
      id: expect.stringMatching(/^undo-update-/),
    });
  });
});

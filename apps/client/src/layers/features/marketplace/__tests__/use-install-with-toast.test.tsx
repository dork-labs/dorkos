/**
 * @vitest-environment jsdom
 *
 * Direct unit tests for `useInstallWithToast`. The hook is also exercised
 * transitively by `InstallConfirmationDialog.test.tsx` and
 * `install-flow.integration.test.tsx`, but those suites mock around the
 * wrapper. These tests mock only `useInstallPackage` and `sonner`, so the
 * toast-id plumbing, per-call callback wiring, and re-render behavior are
 * all covered for real.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useInstallPackage } from '@/layers/entities/marketplace';
import { useAppStore } from '@/layers/shared/model';

import { useInstallWithToast } from '../model/use-install-with-toast';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock('@/layers/entities/marketplace', () => ({
  useInstallPackage: vi.fn(),
}));

// Spy on router navigation so the adapter deep-link toast action can be clicked
// and its target asserted. The real `useOpenConnections` chain runs on top of
// this — `useSafeNavigate` → `useNavigate()` resolves to `mockNavigate`.
const mockNavigate = vi.fn();
vi.mock('@tanstack/react-router', async (importActual) => {
  const actual = await importActual<typeof import('@tanstack/react-router')>();
  return { ...actual, useRouter: () => ({}), useNavigate: () => mockNavigate };
});

const mockLoading = vi.fn(() => 'toast-id-abc');
const mockSuccess = vi.fn();
const mockError = vi.fn();
const mockWarning = vi.fn();
const mockInfo = vi.fn();
const mockDismiss = vi.fn();

vi.mock('sonner', () => ({
  toast: {
    loading: (...args: unknown[]) => mockLoading(...(args as Parameters<typeof mockLoading>)),
    success: (...args: unknown[]) => mockSuccess(...(args as Parameters<typeof mockSuccess>)),
    error: (...args: unknown[]) => mockError(...(args as Parameters<typeof mockError>)),
    warning: (...args: unknown[]) => mockWarning(...(args as Parameters<typeof mockWarning>)),
    info: (...args: unknown[]) => mockInfo(...(args as Parameters<typeof mockInfo>)),
    dismiss: (...args: unknown[]) => mockDismiss(...(args as Parameters<typeof mockDismiss>)),
  },
}));

// ---------------------------------------------------------------------------
// Mutation handle factory
// ---------------------------------------------------------------------------

interface InstallMutationFakes {
  mutate: ReturnType<typeof vi.fn>;
  mutateAsync: ReturnType<typeof vi.fn>;
  reset: ReturnType<typeof vi.fn>;
}

function makeInstallMock(): InstallMutationFakes {
  return {
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    reset: vi.fn(),
  };
}

function setInstallPackageMock(fakes: InstallMutationFakes) {
  vi.mocked(useInstallPackage).mockReturnValue({
    mutate: fakes.mutate,
    mutateAsync: fakes.mutateAsync,
    reset: fakes.reset,
    isPending: false,
    isSuccess: false,
    isError: false,
    error: null,
    data: undefined,
    variables: undefined,
  } as unknown as ReturnType<typeof useInstallPackage>);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('useInstallWithToast', () => {
  let fakes: InstallMutationFakes;

  beforeEach(() => {
    vi.clearAllMocks();
    fakes = makeInstallMock();
    setInstallPackageMock(fakes);
  });

  describe('mutate (fire-and-forget)', () => {
    it('fires a loading toast with the package name and calls the underlying mutate', () => {
      const { result } = renderHook(() => useInstallWithToast());

      act(() => {
        result.current.mutate({ name: '@dorkos/code-reviewer' });
      });

      expect(mockLoading).toHaveBeenCalledTimes(1);
      expect(mockLoading).toHaveBeenCalledWith('Installing Code Reviewer…');
      expect(fakes.mutate).toHaveBeenCalledTimes(1);
      expect(fakes.mutate.mock.calls[0][0]).toEqual({ name: '@dorkos/code-reviewer' });
    });

    it('replaces the loading toast with a success toast using the same toast id', () => {
      const { result } = renderHook(() => useInstallWithToast());

      act(() => {
        result.current.mutate({ name: '@dorkos/code-reviewer' });
      });

      // Per-call callbacks were registered as the 2nd mutate argument.
      const perCall = fakes.mutate.mock.calls[0][1] as {
        onSuccess: (result: unknown) => void;
        onError: (error: unknown) => void;
      };

      // Fire the success callback as TanStack Query would.
      act(() => {
        perCall.onSuccess({ success: true, warnings: [] });
      });

      expect(mockSuccess).toHaveBeenCalledTimes(1);
      expect(mockSuccess).toHaveBeenCalledWith('Installed Code Reviewer', {
        id: 'toast-id-abc',
      });
      // Error toast never fires.
      expect(mockError).not.toHaveBeenCalled();
    });

    it('puts an install that landed with a note into the success toast', () => {
      // An install can succeed and still leave something undone — npm libraries
      // that could not be fetched warn rather than fail (DOR-1341). A bare
      // "Installed" would overstate what happened.
      const { result } = renderHook(() => useInstallWithToast());

      act(() => {
        result.current.mutate({ name: '@dorkos/code-reviewer' });
      });
      const perCall = fakes.mutate.mock.calls[0][1] as { onSuccess: (result: unknown) => void };
      act(() => {
        perCall.onSuccess({
          success: true,
          warnings: [
            'DorkOS could not install this package’s npm libraries because npm is not installed.',
          ],
        });
      });

      const opts = mockSuccess.mock.calls[0][1] as { description?: string };
      expect(opts.description).toContain('npm is not installed');
    });

    it('shows an install with known library problems as a short warning with a way to Installed (DOR-2395)', () => {
      const finding =
        'npm lists known security problems in 7 of this package\'s libraries (2 critical, 3 high, 1 moderate, 1 low). Most serious: tar-mini (critical: "Arbitrary file write"). The package is installed. To see each problem and whether a fix exists, run `npm audit --omit=dev` in /data/plugins/reviewer.';
      const { result } = renderHook(() => useInstallWithToast());

      act(() => {
        result.current.mutate({ name: '@dorkos/code-reviewer' });
      });
      const perCall = fakes.mutate.mock.calls[0][1] as { onSuccess: (result: unknown) => void };
      act(() => {
        perCall.onSuccess({ success: true, warnings: [finding] });
      });

      expect(mockSuccess).not.toHaveBeenCalled();
      expect(mockWarning).toHaveBeenCalledTimes(1);
      const [message, opts] = mockWarning.mock.calls[0] as [
        string,
        { id: string; description?: string; action?: { label: string; onClick: () => void } },
      ];
      expect(message).toMatch(/^Installed /);
      expect(opts.id).toBe('toast-id-abc');
      expect(opts.description).toBe(
        "npm lists known security problems in 7 of this package's libraries (2 critical, 3 high, 1 moderate, 1 low). Details are on its row in Installed."
      );
      expect(opts.action?.label).toBe('Show in Installed');
      opts.action?.onClick();
      expect(mockNavigate).toHaveBeenCalledWith(
        expect.objectContaining({ to: '/marketplace', search: { view: 'installed' } })
      );
    });

    it('shows an install whose libraries could not be checked in the neutral info tone (DOR-2395)', () => {
      const { result } = renderHook(() => useInstallWithToast());

      act(() => {
        result.current.mutate({ name: '@dorkos/code-reviewer' });
      });
      const perCall = fakes.mutate.mock.calls[0][1] as { onSuccess: (result: unknown) => void };
      act(() => {
        perCall.onSuccess({
          success: true,
          warnings: ["Couldn't check this package's libraries for known problems."],
        });
      });

      expect(mockSuccess).not.toHaveBeenCalled();
      expect(mockInfo).toHaveBeenCalledTimes(1);
      const [, opts] = mockInfo.mock.calls[0] as [
        string,
        { description?: string; action?: unknown },
      ];
      expect(opts.description).toBe("Couldn't check this package's libraries for known problems.");
      expect(opts.action).toBeUndefined();
    });

    it('replaces the loading toast with an error toast on failure', () => {
      const { result } = renderHook(() => useInstallWithToast());

      act(() => {
        result.current.mutate({ name: '@dorkos/code-reviewer' });
      });

      const perCall = fakes.mutate.mock.calls[0][1] as {
        onSuccess: (result: unknown) => void;
        onError: (error: unknown) => void;
      };

      act(() => {
        perCall.onError(new Error('network down'));
      });

      expect(mockError).toHaveBeenCalledTimes(1);
      expect(mockError).toHaveBeenCalledWith('Couldn’t install Code Reviewer: network down', {
        id: 'toast-id-abc',
      });
      expect(mockSuccess).not.toHaveBeenCalled();
    });

    it('shows a generic error message when the thrown value is not an Error', () => {
      const { result } = renderHook(() => useInstallWithToast());

      act(() => {
        result.current.mutate({ name: '@dorkos/code-reviewer' });
      });

      const perCall = fakes.mutate.mock.calls[0][1] as {
        onError: (error: unknown) => void;
      };

      act(() => {
        perCall.onError('something bad');
      });

      expect(mockError).toHaveBeenCalledWith('Couldn’t install Code Reviewer. Try again.', {
        id: 'toast-id-abc',
      });
    });
  });

  describe('shape install → Apply action', () => {
    beforeEach(() => {
      useAppStore.setState({ shapeSwitcherOpen: false, shapeSwitcherFocus: null });
    });

    it('adds an "Apply…" action to a shape install success toast that opens the switcher on THIS shape', () => {
      const { result } = renderHook(() => useInstallWithToast());

      act(() => {
        result.current.mutate({ name: 'linear-ops' });
      });

      const perCall = fakes.mutate.mock.calls[0][1] as { onSuccess: (r: unknown) => void };
      act(() => {
        perCall.onSuccess({ type: 'shape', packageName: 'linear-ops', warnings: [] });
      });

      const opts = mockSuccess.mock.calls[0][1] as {
        id: string;
        action?: { label: string; onClick: () => void };
      };
      expect(opts.id).toBe('toast-id-abc');
      expect(opts.action?.label).toBe('Apply…');

      // Clicking opens the switcher landed on the just-installed Shape.
      expect(useAppStore.getState().shapeSwitcherOpen).toBe(false);
      act(() => {
        opts.action?.onClick();
      });
      expect(useAppStore.getState().shapeSwitcherOpen).toBe(true);
      expect(useAppStore.getState().shapeSwitcherFocus).toBe('linear-ops');
    });

    it('carries the same Apply action on the mutateAsync shape path', async () => {
      fakes.mutateAsync.mockResolvedValue({
        type: 'shape',
        packageName: 'flow-board',
        warnings: [],
      });
      const { result } = renderHook(() => useInstallWithToast());

      await act(async () => {
        await result.current.mutateAsync({ name: 'flow-board' });
      });

      const opts = mockSuccess.mock.calls[0][1] as {
        id: string;
        action?: { label: string; onClick: () => void };
      };
      expect(opts.action?.label).toBe('Apply…');

      act(() => {
        opts.action?.onClick();
      });
      expect(useAppStore.getState().shapeSwitcherOpen).toBe(true);
      expect(useAppStore.getState().shapeSwitcherFocus).toBe('flow-board');
    });

    it('adds no action for a non-shape install', () => {
      const { result } = renderHook(() => useInstallWithToast());

      act(() => {
        result.current.mutate({ name: '@dorkos/code-reviewer' });
      });

      const perCall = fakes.mutate.mock.calls[0][1] as { onSuccess: (r: unknown) => void };
      act(() => {
        perCall.onSuccess({ type: 'agent', packageName: '@dorkos/code-reviewer', warnings: [] });
      });

      const opts = mockSuccess.mock.calls[0][1] as { id: string; action?: unknown };
      expect(opts).toEqual({ id: 'toast-id-abc' });
      expect(opts.action).toBeUndefined();
    });
  });

  describe('adapter install → Connections deep-link', () => {
    it('links a messaging adapter to the Connections page', () => {
      const { result } = renderHook(() => useInstallWithToast());

      act(() => {
        result.current.mutate({ name: 'telegram-adapter' });
      });

      const perCall = fakes.mutate.mock.calls[0][1] as { onSuccess: (r: unknown) => void };
      act(() => {
        perCall.onSuccess({
          type: 'adapter',
          packageName: 'telegram-adapter',
          manifest: { adapterType: 'telegram' },
          warnings: [],
        });
      });

      const opts = mockSuccess.mock.calls[0][1] as {
        action?: { label: string; onClick: () => void };
      };
      expect(opts.action?.label).toBe('Open Connections');

      // Clicking navigates to the Connections page, where every app is one list.
      expect(mockNavigate).not.toHaveBeenCalled();
      act(() => {
        opts.action?.onClick();
      });
      expect(mockNavigate).toHaveBeenCalledWith({
        to: '/connections',
        search: {},
      });
    });

    it('links a connector-refinement adapter to the Connections page', () => {
      const { result } = renderHook(() => useInstallWithToast());

      act(() => {
        result.current.mutate({ name: 'gmail-connector' });
      });

      const perCall = fakes.mutate.mock.calls[0][1] as { onSuccess: (r: unknown) => void };
      act(() => {
        perCall.onSuccess({
          type: 'adapter',
          packageName: 'gmail-connector',
          manifest: { adapterType: 'connector' },
          warnings: [],
        });
      });

      const opts = mockSuccess.mock.calls[0][1] as {
        action?: { label: string; onClick: () => void };
      };
      expect(opts.action?.label).toBe('Open Connections');

      // Clicking navigates to the Connections page, where every app is one list.
      expect(mockNavigate).not.toHaveBeenCalled();
      act(() => {
        opts.action?.onClick();
      });
      expect(mockNavigate).toHaveBeenCalledWith({
        to: '/connections',
        search: {},
      });
    });
  });

  describe('mutateAsync (awaitable)', () => {
    it('resolves with the install result and fires a success toast', async () => {
      fakes.mutateAsync.mockResolvedValue({ success: true, packagePath: '/tmp/x', warnings: [] });
      const { result } = renderHook(() => useInstallWithToast());

      let returned: unknown;
      await act(async () => {
        returned = await result.current.mutateAsync({ name: '@dorkos/code-reviewer' });
      });

      expect(mockLoading).toHaveBeenCalledWith('Installing Code Reviewer…');
      expect(mockSuccess).toHaveBeenCalledWith('Installed Code Reviewer', {
        id: 'toast-id-abc',
      });
      expect(returned).toEqual({ success: true, packagePath: '/tmp/x', warnings: [] });
    });

    it('re-throws the error after firing an error toast', async () => {
      fakes.mutateAsync.mockRejectedValue(new Error('permission denied'));
      const { result } = renderHook(() => useInstallWithToast());

      let caught: unknown;
      await act(async () => {
        try {
          await result.current.mutateAsync({ name: '@dorkos/code-reviewer' });
        } catch (err) {
          caught = err;
        }
      });

      expect(mockError).toHaveBeenCalledWith('Couldn’t install Code Reviewer: permission denied', {
        id: 'toast-id-abc',
      });
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).toBe('permission denied');
    });
  });

  describe('re-render safety', () => {
    it('does not fire any toasts on a bare render (no mutation in flight)', () => {
      renderHook(() => useInstallWithToast());

      expect(mockLoading).not.toHaveBeenCalled();
      expect(mockSuccess).not.toHaveBeenCalled();
      expect(mockError).not.toHaveBeenCalled();
    });

    it('does not replay the success toast across multiple re-renders', async () => {
      fakes.mutateAsync.mockResolvedValue({ success: true, warnings: [] });
      const { result, rerender } = renderHook(() => useInstallWithToast());

      await act(async () => {
        await result.current.mutateAsync({ name: '@dorkos/code-reviewer' });
      });

      expect(mockSuccess).toHaveBeenCalledTimes(1);

      // Force several re-renders — the success toast must NOT fire again.
      rerender();
      rerender();
      rerender();

      expect(mockSuccess).toHaveBeenCalledTimes(1);
    });
  });

  describe('return shape', () => {
    it('passes through the mutation state from useInstallPackage', () => {
      vi.mocked(useInstallPackage).mockReturnValue({
        mutate: vi.fn(),
        mutateAsync: vi.fn(),
        reset: vi.fn(),
        isPending: true,
        isSuccess: false,
        isError: false,
        error: null,
        data: undefined,
        variables: { name: '@dorkos/x' },
      } as unknown as ReturnType<typeof useInstallPackage>);

      const { result } = renderHook(() => useInstallWithToast());

      expect(result.current.isPending).toBe(true);
      expect(result.current.isSuccess).toBe(false);
      expect(result.current.variables).toEqual({ name: '@dorkos/x' });
      // The wrapper replaces `mutate` and `mutateAsync` but everything else
      // passes through — consumers can still read the mutation state.
      expect(typeof result.current.mutate).toBe('function');
      expect(typeof result.current.mutateAsync).toBe('function');
      expect(typeof result.current.reset).toBe('function');
    });

    it('fires the loading toast before mutateAsync settles', async () => {
      fakes.mutateAsync.mockResolvedValue({ success: true, warnings: [] });
      const { result } = renderHook(() => useInstallWithToast());

      await act(async () => {
        // Kick off the mutation but don't await until after the sync check.
        const p = result.current.mutateAsync({ name: '@dorkos/code-reviewer' });

        // Loading toast fired synchronously before the promise resolved.
        expect(mockLoading).toHaveBeenCalledTimes(1);
        expect(mockSuccess).not.toHaveBeenCalled();

        // Settle the mutation.
        await p;
      });

      // After settlement, success fires exactly once.
      expect(mockSuccess).toHaveBeenCalledTimes(1);
    });
  });
});

/**
 * @vitest-environment jsdom
 */
/**
 * One link flow for every surface (spec `dorkos-account-by-default` §3): two
 * readers share one code, the code that landed is recorded with the surface
 * that started it, and a relink that did not replace the link records nothing.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import type { Transport } from '@dorkos/shared/transport';
import { TransportProvider } from '@/layers/shared/model';
import { useCloudLink } from '../model/use-cloud-link';

/** Flush promise microtasks + due timers under fake timers. */
async function flush(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function setup(defaults: { refetchOnWindowFocus?: boolean } = {}) {
  vi.useFakeTimers();
  const transport = createMockTransport();
  vi.mocked(transport.getCloudLinkStatus).mockResolvedValue({ state: 'idle' });
  vi.mocked(transport.startCloudLink).mockResolvedValue({
    userCode: 'WXYZ7890',
    verificationUri: 'https://dorkos.ai/activate',
    expiresAt: new Date(Date.now() + 900_000).toISOString(),
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, ...defaults } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>{children}</TransportProvider>
    </QueryClientProvider>
  );
  const both = renderHook(() => ({ here: useCloudLink(), there: useCloudLink() }), { wrapper });
  return { transport, both };
}

/** Let the next poll answer `linked`, optionally with how a relink ended. */
function land(transport: Transport, relinkOutcome?: 'denied') {
  // The server names the approved code, except for a relink that did not
  // replace the link.
  vi.mocked(transport.getCloudLinkStatus).mockResolvedValue({
    state: 'linked',
    accountLabel: 'kai@dork.dev',
    ...(relinkOutcome ? { relinkOutcome } : { approvedCode: 'WXYZ7890' }),
  });
}

describe('the shared link flow', () => {
  afterEach(() => vi.useRealTimers());

  it('shows one code to every reader, and names the surface that started it', async () => {
    const { both } = setup();
    await flush();
    await act(() => both.result.current.here.start({ origin: 'runtime-connect:claude-code' }));
    await flush();

    expect(both.result.current.there.view).toMatchObject({ kind: 'pending', userCode: 'WXYZ7890' });
    expect(both.result.current.there.origin).toBe('runtime-connect:claude-code');
  });

  it('records the code that landed and the surface that started it, once approved', async () => {
    const { transport, both } = setup();
    await flush();
    let code: string | null = null;
    await act(async () => {
      code = await both.result.current.here.start({ origin: 'a' });
    });
    expect(code).toBe('WXYZ7890');
    await flush();
    expect(both.result.current.there.landed).toBeNull();
    land(transport);
    await flush(2500);
    await flush(10);

    expect(both.result.current.there.view.kind).toBe('linked');
    expect(both.result.current.there.landed).toEqual({ userCode: 'WXYZ7890', origin: 'a' });
  });

  it('records nothing for a relink that did not replace the link', async () => {
    const { transport, both } = setup();
    await flush();
    await act(() => both.result.current.here.start({ origin: 'a' }));
    await flush();
    land(transport, 'denied');
    await flush(2500);
    await flush(10);

    expect(both.result.current.there.landed).toBeNull();
  });

  it('sends the chosen name, and a new code for that link keeps it', async () => {
    const { transport, both } = setup();
    await flush();
    await act(() => both.result.current.here.start({ deviceName: 'Front desk' }));
    await flush();
    expect(transport.startCloudLink).toHaveBeenLastCalledWith({ deviceName: 'Front desk' });

    await act(() => both.result.current.there.restart());
    await flush();
    expect(transport.startCloudLink).toHaveBeenCalledTimes(2);
    expect(transport.startCloudLink).toHaveBeenLastCalledWith({ deviceName: 'Front desk' });
  });

  it('sends no name when none was chosen, leaving the default to the server', async () => {
    const { transport, both } = setup();
    await flush();
    await act(() => both.result.current.here.start({ origin: 'a' }));
    await flush();
    expect(transport.startCloudLink).toHaveBeenLastCalledWith({});
  });

  it('names the surface before the request, so a start that fails says so where it was asked', async () => {
    const { transport, both } = setup();
    vi.mocked(transport.startCloudLink).mockRejectedValue(new Error('The cloud is down.'));
    await flush();
    await act(() => both.result.current.here.start({ origin: 'a' }));
    await flush();

    expect(both.result.current.there.origin).toBe('a');
    expect(both.result.current.there.startError).toBe('The cloud is down.');
  });

  it('gets a new code for the same surface after one expires', async () => {
    const { transport, both } = setup();
    await flush();
    await act(() => both.result.current.here.start({ origin: 'a' }));
    await flush();
    vi.mocked(transport.getCloudLinkStatus).mockResolvedValue({ state: 'expired' });
    await flush(2500);
    await flush(10);
    expect(both.result.current.there.view.kind).toBe('expired');

    vi.mocked(transport.getCloudLinkStatus).mockResolvedValue({ state: 'idle' });
    await act(() => both.result.current.there.restart());
    await flush();
    expect(both.result.current.here.origin).toBe('a');
    expect(both.result.current.here.view.kind).toBe('pending');
  });

  it('records nothing when the server says another code was approved (another tab)', async () => {
    const { transport, both } = setup();
    await flush();
    await act(() => both.result.current.here.start({ origin: 'a' }));
    await flush();
    vi.mocked(transport.getCloudLinkStatus).mockResolvedValue({
      state: 'linked',
      accountLabel: 'kai@dork.dev',
      approvedCode: 'OTHER123',
    });
    await flush(2500);
    await flush(10);

    expect(both.result.current.there.view.kind).toBe('linked');
    expect(both.result.current.there.landed).toBeNull();
  });

  it('shows the code another tab started, and drops its own once replaced', async () => {
    const { transport, both } = setup();
    await flush();
    await act(() => both.result.current.here.start({ origin: 'a' }));
    await flush();
    const replacement = {
      userCode: 'OTHER123',
      verificationUri: 'https://dorkos.ai/activate',
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
    };
    vi.mocked(transport.getCloudLinkStatus).mockResolvedValue({
      state: 'pending',
      pending: replacement,
    });
    await flush(2500);
    await flush(10);

    expect(both.result.current.there.view).toMatchObject({ kind: 'pending', userCode: 'OTHER123' });
    expect(both.result.current.here.origin).toBeNull();
  });

  it('reads the flow again when the tab is shown, though the app default no longer does (DOR-2896)', async () => {
    // Another tab can start or finish a link with no event to say so.
    const { transport } = setup({ refetchOnWindowFocus: false });
    await flush();
    const before = vi.mocked(transport.getCloudLinkStatus).mock.calls.length;
    try {
      act(() => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });
      await flush();
      expect(vi.mocked(transport.getCloudLinkStatus).mock.calls.length).toBeGreaterThan(before);
    } finally {
      focusManager.setFocused(undefined);
    }
  });
});

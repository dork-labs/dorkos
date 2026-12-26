// @vitest-environment jsdom
/**
 * "Check for updates" and the update card, together.
 *
 * They used to read two different sources: the check compared npm's version,
 * the card read the desktop app's updater, and nothing joined them. So a person
 * could be told a version was out and see no way to get it. These cases mount
 * the real menu row, the real card and the real hooks behind both, and fake only
 * the edges: the server's answers, the desktop bridge and the toast.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerConfig } from '@dorkos/shared/types';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { QUERY_TIMING } from '@/layers/shared/lib';
import { TransportProvider } from '@/layers/shared/model';
import { UpdatePill } from '../ui/bottom-slot/UpdatePill';
import { useUpdateReady } from '../ui/bottom-slot/use-update-ready';
import { useHeaderBlockMenu } from '../ui/context/use-header-block-menu';

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), loading: vi.fn() },
}));

/** The version row and the card, as the sidebar puts them on one screen. */
function Host() {
  const { nodes } = useHeaderBlockMenu();
  const update = useUpdateReady();
  const row = nodes.find((node) => node.id === 'version');
  return (
    <>
      {row?.kind === 'action' && (
        <button type="button" onClick={() => row.run?.()}>
          Check for updates
        </button>
      )}
      {update.kind !== 'none' && <UpdatePill update={update} />}
    </>
  );
}

/** Mount the host against a server whose config is the default plus `config`. */
async function mount(config: Partial<ServerConfig>) {
  const transport = createMockTransport();
  const base = await transport.getConfig();
  vi.mocked(transport.getConfig).mockResolvedValue({
    ...base,
    version: '1.0.0',
    latestVersion: null,
    isDevMode: false,
    dismissedUpgradeVersions: [],
    ...config,
  });
  const router = createRouter({
    routeTree: createRootRoute({ component: Host, staticData: { header: null } }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  // The app's own default freshness, so a check that only reads memory fails here.
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: QUERY_TIMING.DEFAULT_STALE_TIME_MS } },
  });
  render(
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>
        <RouterProvider router={router} />
      </TransportProvider>
    </QueryClientProvider>
  );
  return { check: await screen.findByRole('button', { name: 'Check for updates' }), transport };
}

/** Put the page inside a desktop shell whose check answers `answer`. */
function stubShell(
  answer: DesktopUpdateCheck | null | Error,
  platform: NodeJS.Platform = 'darwin'
) {
  let emit: (status: DesktopUpdateStatus) => void = () => {};
  const checkForUpdates = vi.fn(async () => {
    if (answer instanceof Error) throw answer;
    return answer;
  });
  window.electronAPI = {
    platform,
    checkForUpdates,
    getUpdateStatus: vi.fn().mockResolvedValue(null),
    onUpdateStatus: (cb: (status: DesktopUpdateStatus) => void) => {
      emit = cb;
      return vi.fn();
    },
  } as unknown as ElectronAPI;
  return { checkForUpdates, emit: (status: DesktopUpdateStatus) => act(() => emit(status)) };
}

/** Every message shown, whatever its tone, leaving out the "Checking…" one. */
function messages(): unknown[] {
  return [toast.success, toast.error, toast.info].flatMap((fn) =>
    vi.mocked(fn).mock.calls.map(([text]) => text)
  );
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  delete window.electronAPI;
});

describe('in the desktop app', () => {
  it('asks the app’s own updater, and the card shows what it found', async () => {
    const shell = stubShell({ outcome: 'downloading', version: '1.1.0' });
    // npm is a version ahead: its app files are not out yet.
    const { check } = await mount({ installKind: 'desktop-mac', latestVersion: '1.2.0' });

    fireEvent.click(check);
    await waitFor(() => expect(shell.checkForUpdates).toHaveBeenCalledTimes(1));
    shell.emit({ state: 'available', version: '1.1.0' });

    expect(screen.getByText('Downloading 1.1.0…')).toBeInTheDocument();
    await waitFor(() =>
      expect(messages()).toEqual(['Mac app 1.1.0 is available. Downloading it now.'])
    );
    shell.emit({ state: 'downloaded', version: '1.1.0' });
    expect(screen.getByText('Restart to update')).toBeInTheDocument();
  });

  it.each<[string, DesktopUpdateCheck | null | Error, NodeJS.Platform, string]>([
    [
      'nothing newer',
      { outcome: 'up-to-date', version: '1.0.0' },
      'darwin',
      'The Mac app is up to date (1.0.0)',
    ],
    [
      'nothing newer on Windows',
      { outcome: 'up-to-date', version: '1.0.0' },
      'win32',
      'The Windows app is up to date (1.0.0)',
    ],
    [
      'an update already downloaded',
      { outcome: 'ready', version: '1.1.0' },
      'darwin',
      'Mac app 1.1.0 is ready. Restart to update.',
    ],
    [
      'a release whose app files are not out',
      { outcome: 'not-ready' },
      'darwin',
      'A new Mac app is still being prepared. Try again in a few minutes.',
    ],
    [
      'an update that would not install',
      { outcome: 'install-failed', version: '1.1.0' },
      'darwin',
      'Mac app 1.1.0 couldn’t install itself. Download a fresh copy.',
    ],
    ['a check that broke', new Error('offline'), 'darwin', 'Couldn’t check for updates'],
    ['a shell that refused to answer', null, 'darwin', 'Couldn’t check for updates'],
  ])('reports %s', async (_name, answer, platform, message) => {
    stubShell(answer, platform);
    const { check } = await mount({ latestVersion: '1.2.0' });

    fireEvent.click(check);

    await waitFor(() => expect(messages()).toEqual([message]));
  });

  it('still answers in a shell too old to be asked', async () => {
    stubShell(null);
    delete window.electronAPI!.checkForUpdates;
    const { check } = await mount({ installKind: 'desktop-mac', latestVersion: '1.0.0' });

    fireEvent.click(check);

    await waitFor(() => expect(messages()).toEqual(['The Mac app is up to date (1.0.0)']));
  });
});

describe('in a browser', () => {
  it.each<[string, Partial<ServerConfig>, string]>([
    [
      'the Mac app’s server',
      { installKind: 'desktop-mac', latestVersion: '1.1.0' },
      'Mac app 1.1.0 is available. Install it from the app on your Mac.',
    ],
    [
      'an npm install',
      { installKind: 'npm', latestVersion: '1.0.0' },
      'DorkOS on npm is up to date (1.0.0)',
    ],
    ['a server that got no answer', { installKind: 'npm' }, 'Couldn’t check for updates'],
    [
      'a hub, which never updates itself here',
      { serverRole: 'hub' },
      'DorkOS in the cloud updates itself',
    ],
  ])('reports %s', async (_name, config, message) => {
    const { check, transport } = await mount(config);
    const asked = vi.mocked(transport.getConfig).mock.calls.length;

    fireEvent.click(check);

    await waitFor(() => expect(messages()).toEqual([message]));
    expect(vi.mocked(transport.getConfig).mock.calls.length).toBeGreaterThan(asked);
  });

  it.each<[ServerConfig['installKind'], string]>([
    ['desktop-mac', 'Mac app 1.1.0 is available. Install it from the app on your Mac.'],
    ['desktop-windows', 'Windows app 1.1.0 is available. Install it from the app on your PC.'],
    ['docker', 'DorkOS 1.1.0 is available. Pull the new Docker image to update.'],
  ])('offers no command for %s, and can be dismissed', async (installKind, line) => {
    const { transport } = await mount({ installKind, latestVersion: '1.1.0' });

    expect(await screen.findByText(line)).toBeInTheDocument();
    expect(screen.queryByText(/Update ready/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss update notification' }));

    await waitFor(() =>
      expect(transport.updateConfig).toHaveBeenCalledWith({
        ui: { dismissedUpgradeVersions: ['1.1.0'] },
      })
    );
  });

  it.each<[ServerConfig['installKind'], string]>([
    [undefined, 'npm update -g dorkos'],
    ['npm', 'npm update -g dorkos'],
    ['homebrew', 'brew upgrade dorkos'],
  ])('hands over the command that fits an install of kind %s', async (installKind, command) => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    await mount({ installKind, latestVersion: '1.1.0' });

    fireEvent.click(await screen.findByText('Update ready: v1.1.0'));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(command));
  });
});

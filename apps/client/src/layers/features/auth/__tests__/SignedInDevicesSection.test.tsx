/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import type { SignedInDeviceList } from '@dorkos/shared/signed-in-devices';

import { TransportProvider } from '@/layers/shared/model';
import { SignedInDevicesSection } from '../ui/SignedInDevicesSection';
import { AuthClientProvider } from '../model/auth-client-context';
import { createFakeAuthClient } from './fake-auth-client';

const NOW = new Date().toISOString();

/** This computer signed in, plus a phone on the network. */
function listWith(canSignOutOthers: boolean): SignedInDeviceList {
  return {
    canSignOutOthers,
    sessions: [
      {
        id: 'here',
        route: 'local',
        createdAt: NOW,
        lastSeenAt: NOW,
        current: true,
        name: 'Chrome on Mac',
      },
      {
        id: 'phone',
        route: 'wifi',
        createdAt: NOW,
        lastSeenAt: NOW,
        current: false,
        name: 'Safari on iPhone',
      },
    ],
  };
}

function setup(list: SignedInDeviceList) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const transport = createMockTransport();
  vi.mocked(transport.listSignedInDevices).mockResolvedValue(list);
  const client = createFakeAuthClient();
  render(
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>
        <AuthClientProvider client={client}>
          <SignedInDevicesSection />
        </AuthClientProvider>
      </TransportProvider>
    </QueryClientProvider>
  );
  return { transport, client };
}

afterEach(() => cleanup());

describe('SignedInDevicesSection', () => {
  it('names each device by its browser, marking this one', async () => {
    setup(listWith(true));
    expect(await screen.findByText('Chrome on Mac')).toBeInTheDocument();
    expect(screen.getByText('Safari on iPhone')).toBeInTheDocument();
    expect(screen.queryByText(/This computer/)).not.toBeInTheDocument();
    expect(screen.getByText('This device')).toBeInTheDocument();
    expect(screen.getByText('Last active just now')).toBeInTheDocument();
    expect(screen.getByText('Your network · Last active just now')).toBeInTheDocument();
    expect(screen.getByText('Not encrypted')).toBeInTheDocument();
  });

  it('at this computer, signs out another device and everywhere else', async () => {
    const user = userEvent.setup();
    const { transport } = setup(listWith(true));
    await user.click(await screen.findByRole('button', { name: 'Sign out Safari on iPhone' }));
    await waitFor(() => expect(transport.signOutDevice).toHaveBeenCalledWith('phone'));

    await user.click(screen.getByRole('button', { name: 'Sign out everywhere else' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Sign out everywhere else' }));
    await waitFor(() => expect(transport.signOutEverywhereElse).toHaveBeenCalledOnce());
  });

  it('reloads a stale list when a device had already gone, and says so', async () => {
    const user = userEvent.setup();
    const { transport } = setup(listWith(true));
    vi.mocked(transport.signOutDevice).mockRejectedValue(
      Object.assign(new Error('That sign-in has already ended.'), { status: 404 })
    );
    await screen.findByText('Safari on iPhone');
    expect(transport.listSignedInDevices).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Sign out Safari on iPhone' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That list was out of date.');
    await waitFor(() => expect(transport.listSignedInDevices).toHaveBeenCalledTimes(2));
  });

  it('offers no Sign out on this device’s row, here or elsewhere', async () => {
    for (const canSignOutOthers of [true, false]) {
      setup(listWith(canSignOutOthers));
      const name = await screen.findByText('Chrome on Mac');
      const row = name.closest('div.rounded-md') as HTMLElement;
      expect(within(row).queryByRole('button')).not.toBeInTheDocument();
      cleanup();
    }
  });

  it('elsewhere, offers no way to sign out other devices and says where', async () => {
    setup(listWith(false));
    await screen.findByText('Safari on iPhone');
    expect(screen.queryByRole('button', { name: /Sign out Safari/ })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Sign out everywhere else' })
    ).not.toBeInTheDocument();
    expect(
      screen.getByText('Sign out other devices on the computer DorkOS runs on.')
    ).toBeInTheDocument();
  });

  it('at this computer, lets a network device run agents only after a passkey check', async () => {
    const list = listWith(true);
    list.sessions[1] = { ...list.sessions[1]!, runsAgents: false };
    const { transport } = setup(list);
    vi.mocked(transport.setDeviceRunsAgents)
      .mockResolvedValueOnce({ kind: 'passkey-check', options: { challenge: 'Y2hhbGxlbmdl' } })
      .mockResolvedValueOnce({ kind: 'done' });
    const get = vi.fn().mockResolvedValue(fakeAssertion());
    Object.defineProperty(navigator, 'credentials', { value: { get }, configurable: true });

    // The risk is said once, in the confirm, not again on the row.
    const toggle = await screen.findByRole('switch', { name: 'Run agents from Safari on iPhone' });
    expect(
      screen.queryByText('Anyone on the same network could take over this sign-in.')
    ).not.toBeInTheDocument();
    await userEvent.click(toggle);
    expect(await screen.findByText('Run agents from Safari on iPhone?')).toBeInTheDocument();
    expect(
      screen.getByText('Anyone on the same network could take over this sign-in.')
    ).toBeInTheDocument();
    expect(screen.getByText('It turns off after 12 hours idle.')).toBeInTheDocument();
    expect(transport.setDeviceRunsAgents).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    await waitFor(() => expect(transport.setDeviceRunsAgents).toHaveBeenCalledTimes(2));
    expect(get).toHaveBeenCalledTimes(1);
    expect(vi.mocked(transport.setDeviceRunsAgents).mock.calls[1]![2]).toMatchObject({
      response: { signature: expect.any(String) },
    });
  });

  it('elsewhere, shows the switch but never changes it', async () => {
    const list = listWith(false);
    list.sessions[1] = { ...list.sessions[1]!, runsAgents: false };
    const { transport } = setup(list);
    const toggle = await screen.findByRole('switch', { name: 'Run agents from Safari on iPhone' });
    expect(toggle).toBeDisabled();
    expect(screen.getByText('Change this on the computer DorkOS runs on.')).toBeInTheDocument();
    expect(transport.listNetworkSignInRequests).not.toHaveBeenCalled();
  });

  it('shows a waiting device with its match code, and its code once approved', async () => {
    const { transport } = setup(listWith(true));
    vi.mocked(transport.listNetworkSignInRequests).mockResolvedValue({
      requests: [
        {
          id: 'req-1',
          deviceName: 'Firefox on Linux',
          address: '192.168.1.40',
          requestedAt: NOW,
          expiresAt: NOW,
          matchCode: 'K7QX',
          approved: false,
        },
      ],
    });
    vi.mocked(transport.approveNetworkSignIn)
      .mockResolvedValueOnce({ kind: 'passkey-check', options: { challenge: 'Y2hhbGxlbmdl' } })
      .mockResolvedValueOnce({
        kind: 'approved',
        code: 'ABC234',
        expiresAt: new Date(Date.now() + 4.5 * 60_000).toISOString(),
      });
    Object.defineProperty(navigator, 'credentials', {
      value: { get: vi.fn().mockResolvedValue(fakeAssertion()) },
      configurable: true,
    });

    expect(await screen.findByText(/Firefox on Linux · 192\.168\.1\.40/)).toBeInTheDocument();
    expect(screen.getByLabelText('K 7 Q X')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByLabelText('A B C 2 3 4')).toBeInTheDocument();
    expect(screen.getByText('Expires in 5 minutes.')).toBeInTheDocument();
    // Only the code to type is left.
    expect(screen.queryByLabelText('K 7 Q X')).not.toBeInTheDocument();
  });

  it('a failed approve says so inside that request’s card', async () => {
    const { transport } = setup(listWith(true));
    vi.mocked(transport.listNetworkSignInRequests).mockResolvedValue({
      requests: [
        {
          id: 'req-1',
          deviceName: 'Firefox on Linux',
          address: '192.168.1.40',
          requestedAt: NOW,
          expiresAt: NOW,
          matchCode: 'K7QX',
          approved: false,
        },
      ],
    });
    vi.mocked(transport.approveNetworkSignIn).mockRejectedValue(new Error('down'));
    await userEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('That didn’t work. Nothing changed. Try again.');
    expect(alert.closest('.rounded-md')).toContainElement(
      screen.getByRole('button', { name: 'Approve' })
    );
  });

  it('in the Mac app, sends approving to the browser on this computer and never asks for a passkey', async () => {
    const openExternal = vi.fn().mockResolvedValue(true);
    vi.stubGlobal('electronAPI', { getServerPort: () => 4242, openExternal });
    try {
      const { transport } = setup(listWith(true));
      // Everything here is what the device chose to send, so none of it may steer the button.
      vi.mocked(transport.listNetworkSignInRequests).mockResolvedValue({
        requests: [
          {
            id: 'req-1/../../https://evil.example',
            deviceName: 'https://evil.example/?settings=security',
            address: '//evil.example:443',
            requestedAt: NOW,
            expiresAt: NOW,
            matchCode: 'K7QX',
            approved: false,
          },
        ],
      });
      expect(
        await screen.findByText('Open DorkOS in your browser on this computer to approve.')
      ).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Open in browser' }));
      // A fixed address: nothing from the request is in it.
      expect(openExternal).toHaveBeenCalledTimes(1);
      expect(openExternal).toHaveBeenCalledWith(`${window.location.origin}/?settings=security`);
      expect(String(openExternal.mock.calls[0]![0])).not.toContain('evil');
      expect(transport.approveNetworkSignIn).not.toHaveBeenCalled();
      // Declining needs no passkey, so it stays.
      expect(screen.getByRole('button', { name: 'Decline' })).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('with no passkey on this computer, says to add one and shows no code', async () => {
    const { transport } = setup(listWith(true));
    vi.mocked(transport.listNetworkSignInRequests).mockResolvedValue({
      requests: [
        {
          id: 'req-1',
          deviceName: 'Firefox on Linux',
          address: '192.168.1.40',
          requestedAt: NOW,
          expiresAt: NOW,
          matchCode: 'K7QX',
          approved: false,
        },
      ],
    });
    vi.mocked(transport.approveNetworkSignIn).mockResolvedValue({ kind: 'needs-passkey' });
    await userEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    expect(
      await screen.findByText(
        'Add a passkey on this computer first (Safari or Chrome), then approve here.'
      )
    ).toBeInTheDocument();
    // The next step is adding one: no Approve until a passkey is here.
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add a passkey' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Decline' })).toBeInTheDocument();
  });

  it('once a passkey for this computer is listed, Approve is back', async () => {
    const { transport } = setup(listWith(true));
    vi.mocked(transport.listNetworkSignInRequests).mockResolvedValue({
      requests: [
        {
          id: 'req-1',
          deviceName: 'Firefox on Linux',
          address: '192.168.1.40',
          requestedAt: NOW,
          expiresAt: NOW,
          matchCode: 'K7QX',
          approved: false,
        },
      ],
    });
    vi.mocked(transport.listOwnerFactors).mockResolvedValue({
      factors: [
        {
          id: 'k-here',
          kind: 'passkey',
          label: 'Desk',
          host: 'localhost',
          addedAt: NOW,
          worksFromAway: false,
        },
      ],
      everHadAway: false,
    });
    vi.mocked(transport.approveNetworkSignIn).mockResolvedValue({ kind: 'needs-passkey' });
    await userEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(transport.approveNetworkSignIn).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add a passkey' })).not.toBeInTheDocument();
  });
});

/** A browser passkey answer, as `navigator.credentials.get` resolves; no real authenticator. */
function fakeAssertion() {
  const bytes = (text: string) => new TextEncoder().encode(text).buffer;
  return {
    id: 'cred-1',
    rawId: bytes('cred-1'),
    type: 'public-key',
    response: {
      clientDataJSON: bytes('{}'),
      authenticatorData: bytes('auth'),
      signature: bytes('sig'),
      userHandle: null,
    },
  };
}

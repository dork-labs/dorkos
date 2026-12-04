/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import type { Transport } from '@dorkos/shared/transport';
import { TransportProvider } from '@/layers/shared/model';
import { CloudLinkPanel } from '../ui/CloudLinkPanel';

function renderPanel(transport: Transport) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>
        <CloudLinkPanel />
      </TransportProvider>
    </QueryClientProvider>
  );
}

/**
 * A transport whose server suggests `suggested` for this computer's name (none
 * when `undefined`) and answers a link start with a code.
 */
function transportSuggesting(suggested: string | undefined): Transport {
  const transport = createMockTransport();
  vi.mocked(transport.getCloudLinkStatus).mockResolvedValue(
    suggested === undefined ? { state: 'idle' } : { state: 'idle', suggestedDeviceName: suggested }
  );
  vi.mocked(transport.startCloudLink).mockResolvedValue({
    userCode: 'WXYZ7890',
    verificationUri: 'https://dorkos.ai/activate',
    expiresAt: new Date(Date.now() + 900_000).toISOString(),
  });
  return transport;
}

/** The name field, once the server's suggestion is in it. */
async function nameField(suggested: string): Promise<HTMLInputElement> {
  const field = (await screen.findByLabelText('Name for this computer')) as HTMLInputElement;
  await waitFor(() => expect(field.value).toBe(suggested));
  return field;
}

const linkButton = () => screen.getByRole('button', { name: /link this computer/i });

describe('CloudLinkPanel device name', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('shows the name it was linked under before, and links again under it without sending a name', async () => {
    // Linked as "Studio Mac", then unlinked: the server still suggests that name.
    const transport = transportSuggesting('Studio Mac');
    renderPanel(transport);
    await nameField('Studio Mac');

    await userEvent.click(linkButton());

    await waitFor(() => expect(transport.startCloudLink).toHaveBeenCalledWith({}));
  });

  it('links under the name the person typed instead, tidied', async () => {
    const transport = transportSuggesting('Mac 4F2');
    renderPanel(transport);
    const field = await nameField('Mac 4F2');

    await userEvent.clear(field);
    await userEvent.type(field, '  Front   desk ');
    await userEvent.click(linkButton());

    await waitFor(() =>
      expect(transport.startCloudLink).toHaveBeenCalledWith({ deviceName: 'Front desk' })
    );
  });

  it('holds the link until the name has something visible in it', async () => {
    const transport = transportSuggesting('Mac 4F2');
    renderPanel(transport);
    const field = await nameField('Mac 4F2');

    await userEvent.clear(field);
    expect(linkButton()).toBeDisabled();
    await userEvent.type(field, '\u200b ');
    expect(linkButton()).toBeDisabled();
    expect(transport.startCloudLink).not.toHaveBeenCalled();
  });

  it('leaves the name empty, and the link waiting, until the server suggests one', async () => {
    renderPanel(transportSuggesting(undefined));
    const field = await screen.findByLabelText('Name for this computer');

    expect((field as HTMLInputElement).value).toBe('');
    expect(field).toHaveAccessibleDescription('Your account shows this name.');
    expect(linkButton()).toBeDisabled();
  });

  it('says which name the waiting code links as', async () => {
    const transport = transportSuggesting('Mac 4F2');
    vi.mocked(transport.startCloudLink).mockResolvedValue({
      userCode: 'WXYZ7890',
      verificationUri: 'https://dorkos.ai/activate',
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
      deviceName: 'Studio Mac',
    });
    renderPanel(transport);
    await nameField('Mac 4F2');

    await userEvent.click(linkButton());

    expect(await screen.findByText('Linking as Studio Mac')).toBeInTheDocument();
  });
});

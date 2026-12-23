/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Transport } from '@dorkos/shared/transport';
import { createMockPage, createMockTransport } from '@dorkos/test-utils';
import { TransportProvider } from '@/layers/shared/model';
import { ListAddForm } from '../ui/ListAddForm';

const PAGE = createMockPage({ pageId: 'page-q3', title: 'Q3 deck' });

function setup(addToPageList: Transport['addToPageList']) {
  const transport = createMockTransport({ addToPageList });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>
        <ListAddForm page={PAGE} />
      </TransportProvider>
    </QueryClientProvider>
  );
}

afterEach(() => cleanup());

describe('adding someone to a page`s list', () => {
  it('adds one address when it has an @, and says who can open it', async () => {
    const user = userEvent.setup();
    const addToPageList = vi.fn().mockResolvedValue({
      page: { ...PAGE, waysIn: { list: true, password: false, link: false } },
      added: { kind: 'address', value: 'robin@acme.example' },
    });
    setup(addToPageList);
    await user.type(screen.getByLabelText('Add someone'), 'Robin@Acme.example');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(addToPageList).toHaveBeenCalledWith({
      pageId: 'page-q3',
      add: { kind: 'address', value: 'Robin@Acme.example' },
    });
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Added. robin@acme.example can open it.'
    );
    expect(screen.getByLabelText('Add someone')).toHaveValue('');
  });

  it('adds a whole domain without an @, and says everyone there can open it', async () => {
    const user = userEvent.setup();
    const addToPageList = vi.fn().mockResolvedValue({
      page: PAGE,
      added: { kind: 'domain', value: 'acme.example' },
      notice: 'anyone_at_domain',
    });
    setup(addToPageList);
    await user.type(screen.getByLabelText('Add someone'), 'acme.example');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(addToPageList).toHaveBeenCalledWith({
      pageId: 'page-q3',
      add: { kind: 'domain', value: 'acme.example' },
    });
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Anyone with email at acme.example can open it.'
    );
  });

  it('shows a refusal in plain words and keeps what was typed', async () => {
    const user = userEvent.setup();
    const refusal = Object.assign(
      new Error('That’s a public email service. Add one address there instead.'),
      { status: 400, code: 'invalid_request', body: { code: 'invalid_request' } }
    );
    setup(vi.fn().mockRejectedValue(refusal));
    await user.type(screen.getByLabelText('Add someone'), 'mail.example');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That’s a public email service. Add one address there instead.'
    );
    expect(screen.getByLabelText('Add someone')).toHaveValue('mail.example');
  });

  it('has nothing to add until something is typed', () => {
    setup(vi.fn());
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
  });
});

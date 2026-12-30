// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { CommunityWireReport } from '@dorkos/shared/community-wire';
import { ReportQueue } from '../moderation/ReportQueue.js';
import { HostTakedowns } from '../takedowns/HostTakedowns.js';
import { mockFetch } from '../owner-replacement/__tests__/harness.js';

const COMMUNITY = '00000000-0000-4000-8000-0000000000d1';
const ENTRY = '0b6c1a52-7e1f-4d0e-9a53-3c1e2b7f9d10';
const report: CommunityWireReport = {
  id: '00000000-0000-4000-8000-0000000000f1',
  entryId: ENTRY,
  channelId: '00000000-0000-4000-8000-0000000000c1',
  source: 'member',
  checkName: null,
  reason: 'illegal',
  note: null,
  status: 'open',
  action: null,
  reporter: { memberId: '00000000-0000-4000-8000-000000000001', displayName: 'Alice' },
  author: {
    memberId: '00000000-0000-4000-8000-0000000000a9',
    displayName: 'Bob',
    kind: 'human',
  },
  excerpt: 'buy now',
  createdAt: '2026-10-10T00:00:00.000Z',
  resolvedAt: null,
};
const perform = async (operation: () => Promise<unknown>) => {
  await operation();
};

function stubClipboard(writeText: (value: string) => Promise<void>) {
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('shows the ID on open and resolved flags, and when the message itself is hidden', async () => {
  const hidden = { ...report, excerpt: null };
  const resolved: CommunityWireReport = {
    ...report,
    status: 'actioned',
    action: 'remove',
    resolvedAt: '2026-10-11T00:00:00.000Z',
  };
  mockFetch({
    'GET /api/v1/reports': (call) => ({
      status: 200,
      body: { reports: [call.url.includes('status=open') ? hidden : resolved] },
    }),
  });
  render(<ReportQueue busy={false} perform={perform} />);
  expect(await screen.findByText("In a channel you haven't joined.")).toBeTruthy();
  expect(screen.getByText(ENTRY)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Show resolved' }));
  expect(await screen.findByText(/Message removed/u)).toBeTruthy();
  expect(screen.getByText(ENTRY)).toBeTruthy();
});

it('copies an ID the takedown form takes and sends as the message', async () => {
  let copied = '';
  stubClipboard(async (value) => {
    copied = value;
  });
  const path = `/api/v1/host/communities/${COMMUNITY}/takedowns`;
  const calls = mockFetch({
    'GET /api/v1/reports': { status: 200, body: { reports: [report] } },
    'GET /api/v1/host/takedowns': {
      status: 200,
      body: { takedowns: [], nextAfter: null, evidenceStore: false },
    },
    [`POST ${path}`]: { status: 201, body: {} },
  });
  const queue = render(<ReportQueue busy={false} perform={perform} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Copy message ID' }));
  expect(await screen.findByText('Copied.')).toBeTruthy();
  // The note clears itself, so two messages never both say it.
  await waitFor(() => expect(screen.queryByText('Copied.')).toBeNull(), { timeout: 4000 });
  queue.unmount();

  const { container } = render(
    <HostTakedowns community={{ id: COMMUNITY, name: 'Garden', legalHold: null }} />
  );
  const details = container.querySelector('details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
  fireEvent.change(await screen.findByLabelText('Message ID'), { target: { value: copied } });
  fireEvent.click(screen.getByRole('radio', { name: 'Child safety' }));
  fireEvent.change(screen.getByLabelText('Your password'), { target: { value: 'test-only' } });
  fireEvent.click(screen.getByRole('button', { name: 'Take down' }));
  expect(await screen.findByText(/^Taken down\./u)).toBeTruthy();
  expect(calls.find((call) => call.method === 'POST')?.body).toMatchObject({
    target: { kind: 'entry', entryId: ENTRY },
  });
});

it('selects the ID to copy by hand when the browser blocks copying', async () => {
  stubClipboard(() => Promise.reject(new Error('blocked')));
  mockFetch({ 'GET /api/v1/reports': { status: 200, body: { reports: [report] } } });
  render(<ReportQueue busy={false} perform={perform} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Copy message ID' }));
  expect(await screen.findByText(/^This browser blocked copying\./u)).toBeTruthy();
  expect(window.getSelection()?.toString()).toBe(ENTRY);
});

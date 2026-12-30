/** @vitest-environment jsdom */
// A page an agent put on a room's canvas that can't show says why, in the
// shared empty state, with a way out — never an error page inside the frame.
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { BrowserBody } from '../ui/BrowserPreviewFrame';
import type { ResolveError } from '../model/use-resolved-frame';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const ROOM_PAGE = `/api/rooms/R/canvas/media/${'a'.repeat(16)}-${'b'.repeat(64)}.html`;

/** Render the body for a room page in one of its states. */
function renderBody(resolveError: ResolveError | null, extra: { onReload?: () => void } = {}) {
  const onReload = extra.onReload ?? vi.fn();
  const onOpenExternally = vi.fn();
  render(
    <BrowserBody
      target={{ mode: 'room-page', url: ROOM_PAGE }}
      resolved={null}
      frameSource={null}
      resolveError={resolveError}
      reloadNonce={0}
      resourceErrorCount={0}
      title="status.html"
      onOpenExternally={onOpenExternally}
      onReload={onReload}
      iframeRef={createRef()}
      onFrameLoad={vi.fn()}
    />
  );
  return { onReload, onOpenExternally };
}

describe('a room page that cannot show', () => {
  it('names the missing file and offers a reload', () => {
    const { onReload } = renderBody({ kind: 'file-gone' });
    expect(screen.getByRole('status')).toHaveTextContent('status.html isn’t in the room’s files');
    expect(screen.getByText(/Ask whoever shared it to share it again/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(onReload).toHaveBeenCalledOnce();
  });

  it('says it could not be reached, with reload and open in your browser', () => {
    const { onOpenExternally } = renderBody({ kind: 'unreachable' });
    expect(screen.getByText('Couldn’t open this page')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open in your browser' }));
    expect(onOpenExternally).toHaveBeenCalledOnce();
  });

  it('keeps the owner’s private page private from every other viewer', () => {
    renderBody({ kind: 'private-page' });
    expect(screen.getByRole('status')).toHaveTextContent('This page is private');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says an own page’s files are gone, with no reload that cannot bring them back', () => {
    renderBody({ kind: 'page-gone' });
    expect(screen.getByRole('status')).toHaveTextContent('This page’s files aren’t here');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says "Opening" only once a page has taken a moment', () => {
    vi.useFakeTimers();
    renderBody(null);
    expect(screen.queryByText(/Opening/)).toBeNull();
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(screen.getByText('Opening status.html…')).toBeInTheDocument();
  });
});

// Purpose: a page that sets no background stays readable in the dark theme.
it('draws white behind a page once it has loaded, and not before', () => {
  const resolved = {
    src: 'about:blank',
    sandbox: '',
    previewOrigin: null,
    bridgeEligibility: null,
  };
  render(
    <BrowserBody
      target={{ mode: 'room-page', url: ROOM_PAGE }}
      resolved={resolved}
      frameSource={resolved.src}
      resolveError={null}
      reloadNonce={0}
      resourceErrorCount={0}
      title="status.html"
      onOpenExternally={vi.fn()}
      onReload={vi.fn()}
      iframeRef={createRef()}
      onFrameLoad={vi.fn()}
    />
  );
  const frame = screen.getByTitle('status.html');
  expect(frame).not.toHaveClass('bg-white');
  fireEvent.load(frame);
  expect(frame).toHaveClass('bg-white');
});

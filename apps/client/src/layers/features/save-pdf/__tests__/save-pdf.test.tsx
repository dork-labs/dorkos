/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, renderHook, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { toast } from 'sonner';
import { useAppStore } from '@/layers/shared/model';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  Toaster,
} from '@/layers/shared/ui';
import { SavePdfMenuItem, useSavePdfTarget } from '..';
import { savePdf } from '../lib/save-pdf';

const save = vi.fn();
const reveal = vi.fn();

/** Put one tab's body on screen, beside a frame that must never be the one printed. */
function showPanel(body: string) {
  document.body.innerHTML = `<iframe id="other"></iframe><div id="right-panel-content">${body}</div>`;
}

beforeEach(() => {
  save.mockResolvedValue({ status: 'saved', fileName: 'Plan.pdf', id: 'saved-1' });
  vi.stubGlobal('electronAPI', { platform: 'darwin', savePdf: save, revealSavedPdf: reveal });
});

afterEach(() => {
  cleanup();
  toast.dismiss();
  document.body.innerHTML = '';
  document.documentElement.className = '';
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('savePdf', () => {
  it('names the open tab’s own frame, and says scrolling parts may be missing', async () => {
    showPanel('<iframe data-print-source="true"></iframe>');
    render(<Toaster />);

    await savePdf({ title: 'Queue' });

    expect(save).toHaveBeenCalledWith({ frameIndex: 1, frameCount: 2, title: 'Queue' });
    expect(await screen.findByText('Saved as PDF')).toBeInTheDocument();
    expect(screen.getByText('Plan.pdf. Parts that scroll may be cut off.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reveal in Finder' }));
    expect(reveal).toHaveBeenCalledWith('saved-1');
  });

  it('prints a widget from a light copy that keeps what was typed, then removes it', async () => {
    document.documentElement.className = 'dark';
    showPanel('<div data-print-source="true"><h1>Bakery</h1><input /><img loading="lazy" /></div>');
    document.querySelector('input')!.value = 'Robin';
    let printed: Document | undefined;
    save.mockImplementation(async ({ frameIndex }: { frameIndex: number }) => {
      printed = window.frames[frameIndex]!.document;
      expect(printed.documentElement).toHaveClass('light');
      expect(printed.documentElement).not.toHaveClass('dark');
      expect(printed.querySelector('h1')?.textContent).toBe('Bakery');
      expect(printed.querySelector('input')?.value).toBe('Robin');
      expect(printed.querySelector('img')).toHaveProperty('loading', 'eager');
      return { status: 'cancelled' };
    });

    await savePdf({ title: 'Bakery' });

    expect(printed).toBeDefined();
    expect(window.frames.length).toBe(1);
    expect(document.documentElement).toHaveClass('dark');
  });

  it('says so when it failed, and says nothing when the person cancelled', async () => {
    showPanel('<iframe data-print-source="true"></iframe>');
    render(<Toaster />);

    save.mockResolvedValueOnce({ status: 'cancelled' });
    await savePdf({ title: 'Queue' });
    save.mockRejectedValueOnce(new Error('gone'));
    await savePdf({ title: 'Queue' });

    expect(await screen.findByText('Couldn’t save the PDF')).toBeInTheDocument();
    expect(screen.getByText('Try again, or pick another folder.')).toBeInTheDocument();
    expect(screen.queryByText('Saved as PDF')).not.toBeInTheDocument();
  });

  it('runs one save at a time', async () => {
    showPanel('<iframe data-print-source="true"></iframe>');
    await Promise.all([savePdf({ title: 'Queue' }), savePdf({ title: 'Queue' })]);
    expect(save).toHaveBeenCalledTimes(1);
  });
});

describe('SavePdfMenuItem', () => {
  const openMenu = () =>
    render(
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger>open</DropdownMenuTrigger>
        <DropdownMenuContent>
          <SavePdfMenuItem target={{ title: 'Queue' }} />
        </DropdownMenuContent>
      </DropdownMenu>
    );

  it('is off until the page has loaded', async () => {
    showPanel('<iframe></iframe>');
    openMenu();
    expect(await screen.findByRole('menuitem', { name: 'Save as PDF…' })).toHaveAttribute(
      'data-disabled'
    );
  });

  it('is on once it has', async () => {
    showPanel('<iframe data-print-source="true"></iframe>');
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Save as PDF…' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  });
});

describe('useSavePdfTarget', () => {
  const open = (content: unknown) =>
    useAppStore.setState({
      roomCanvasLiveRoomId: null,
      openDocuments: [{ id: 'd1', content }] as never,
    });
  const target = () =>
    renderHook(() => useSavePdfTarget({ title: 'Plan', documentId: 'd1' })).result.current;

  it('offers a doc with its text, and a widget', () => {
    open({ type: 'markdown', content: '# Plan' });
    expect(target()).toEqual({ title: 'Plan', markdown: '# Plan', isEditing: false });
    open({ type: 'widget', definition: {} });
    expect(target()).toEqual({ title: 'Plan' });
  });

  it('waits while a room doc has edits that are not kept yet', () => {
    useAppStore.setState({
      roomCanvasLiveRoomId: 'r1',
      roomCanvasDocuments: { r1: [{ id: 'd1', content: { type: 'markdown', content: 'old' } }] },
      roomCanvasEditing: { r1: 'd1' },
    } as never);
    expect(target()).toMatchObject({ isEditing: true });
  });

  it('offers nothing for a kind that has its own file, or in a browser', () => {
    open({ type: 'image', src: 'https://example.com/a.png' });
    expect(target()).toBeNull();
    open({ type: 'markdown', content: '# Plan' });
    vi.stubGlobal('electronAPI', undefined);
    expect(target()).toBeNull();
  });
});

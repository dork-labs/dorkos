// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../dialog';
import { Toaster } from '../sonner';

// A toast captures the pointer to follow a swipe; jsdom has no such method.
beforeAll(() => {
  Element.prototype.setPointerCapture ??= () => {};
});

afterEach(() => {
  toast.dismiss();
  cleanup();
});

describe('Toaster', () => {
  it('runs a toast action over an open dialog and leaves the dialog open', async () => {
    // jsdom loads no stylesheet, so the class that turns pointer events back on can't apply here.
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onUndo = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <>
        <Dialog open onOpenChange={onOpenChange}>
          <DialogContent>
            <DialogTitle>Settings</DialogTitle>
            <DialogDescription>Your settings</DialogDescription>
          </DialogContent>
        </Dialog>
        <Toaster />
      </>
    );
    toast.success('Saved', { action: { label: 'Undo', onClick: onUndo } });

    await user.click(await screen.findByText('Undo'));

    expect(onUndo).toHaveBeenCalledOnce();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

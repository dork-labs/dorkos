/**
 * Whether the "Which of these agents did you make?" dialog is open. Kept out of
 * the Inbox popover: opening a dialog moves focus out of the popover, which
 * closes it, and a dialog drawn inside it would close too.
 *
 * @module widgets/inbox-bell/model/owner-made-dialog-store
 */
import { create } from 'zustand';

interface OwnerMadeDialogState {
  open: boolean;
  setOpen: (open: boolean) => void;
}

/** The owner-made question's dialog, opened from its Inbox row. */
export const useOwnerMadeDialogStore = create<OwnerMadeDialogState>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

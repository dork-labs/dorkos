/**
 * Whether the "Which of these agents did you make?" dialog is open, and for
 * what: the one-time question, or the marked agents that moved. Kept out of the
 * Inbox popover: opening a dialog moves focus out of the popover, which closes
 * it, and a dialog drawn inside it would close too.
 *
 * @module widgets/inbox-bell/model/owner-made-dialog-store
 */
import { create } from 'zustand';
import type { OwnerMadePromptMode } from '@/layers/features/permissions';

interface OwnerMadeDialogState {
  open: boolean;
  /** Which list the dialog shows, and which answer Save sends. */
  mode: OwnerMadePromptMode;
  setOpen: (open: boolean) => void;
  /** Open the dialog for the one-time question, or for the agents that moved. */
  show: (mode: OwnerMadePromptMode) => void;
}

/** The owner-made dialog, opened from its Inbox rows. */
export const useOwnerMadeDialogStore = create<OwnerMadeDialogState>((set) => ({
  open: false,
  mode: 'question',
  setOpen: (open) => set({ open }),
  show: (mode) => set({ open: true, mode }),
}));

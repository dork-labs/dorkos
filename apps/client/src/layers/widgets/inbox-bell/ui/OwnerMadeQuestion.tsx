/**
 * The one-time "Which of these agents did you make?" question in the Inbox
 * (spec `fewer-asks` §7.3): a Needs you row that opens the question, and the
 * dialog's host outside the popover. Nothing opens on launch.
 *
 * @module widgets/inbox-bell/ui/OwnerMadeQuestion
 */
import { UserCheck } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { InboxDecisionRow } from '@/layers/features/inbox';
import {
  OWNER_MADE_PROMPT_BODY,
  OWNER_MADE_PROMPT_OPEN,
  OWNER_MADE_PROMPT_TITLE,
  OwnerMadePromptDialog,
} from '@/layers/features/permissions';
import { useOwnerMadeDialogStore } from '../model/owner-made-dialog-store';

/**
 * The Needs you row. Shown while the question is open (some agent undecided);
 * it fades out over 150ms once answered, at once under reduced motion.
 *
 * @param props.open - The question is open, from the waiting queue.
 * @param props.onAnswer - Called as the dialog opens, to close the Inbox.
 */
export function OwnerMadeQuestionItem({ open, onAnswer }: { open: boolean; onAnswer: () => void }) {
  const show = useOwnerMadeDialogStore((state) => state.show);
  const reduced = useReducedMotion();
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          key="owner-made-question"
          className="mt-2"
          exit={{ opacity: 0, transition: { duration: reduced ? 0 : 0.15, ease: 'easeIn' } }}
        >
          <InboxDecisionRow
            icon={UserCheck}
            title={OWNER_MADE_PROMPT_TITLE}
            why={OWNER_MADE_PROMPT_BODY}
            actions={{
              kind: 'word',
              label: OWNER_MADE_PROMPT_OPEN,
              onClick: () => {
                onAnswer();
                // The Inbox's own sheet closes first, so two sheets never stack on a phone.
                window.setTimeout(() => show('question'), reduced ? 0 : INBOX_CLOSE_MS);
              },
            }}
          />
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** How long the Inbox takes to close before the question, or the moved list, opens. */
export const INBOX_CLOSE_MS = 300;

/**
 * Put focus back on the Inbox button when the question closes (Save, Skip or
 * Esc), never on the page body. Falls back to the dialog's default when the
 * Inbox button is gone (nothing else waits).
 */
function focusInbox(event: Event): void {
  const trigger = document.querySelector<HTMLElement>('[data-inbox-trigger]');
  if (!trigger) return;
  event.preventDefault();
  trigger.focus();
}

/**
 * The question's dialog, mounted beside the Inbox so closing the Inbox keeps
 * it. It also lists the marked agents that moved, from that notice's Choose.
 */
export function OwnerMadeQuestionHost() {
  const open = useOwnerMadeDialogStore((state) => state.open);
  const mode = useOwnerMadeDialogStore((state) => state.mode);
  const setOpen = useOwnerMadeDialogStore((state) => state.setOpen);
  return (
    <OwnerMadePromptDialog
      open={open}
      mode={mode}
      onOpenChange={setOpen}
      onCloseAutoFocus={focusInbox}
    />
  );
}

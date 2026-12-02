/**
 * A yes-or-no answer as two worded buttons under the row's body, the way the
 * Settings rows ask: the yes filled and first, the no quiet beside it.
 *
 * @module features/inbox/ui/InboxAnswerButtons
 */
import type { Ref } from 'react';
import { Button } from '@/layers/shared/ui';

/**
 * A button that never runs past its row: at most the row's width, its label
 * wrapping onto a second line with the height growing to fit, never below the
 * size's own 44px (phone) and 32px (desktop).
 */
const WRAPPING = 'h-auto min-h-11 max-w-full py-1.5 whitespace-normal md:h-auto md:min-h-8';

/** Props for {@link InboxAnswerButtons}. */
export interface InboxAnswerButtonsProps {
  /** The yes, as an outcome: "Allow". */
  approveLabel: string;
  /** The no, as an outcome: "Not now". */
  rejectLabel: string;
  onApprove(): void;
  onReject(): void;
  /** Whether either answer is in flight. */
  disabled: boolean;
  /** The network may lower access, but may not grant it. */
  canApprove?: boolean;
  /** The no button, so a closed note field can hand focus back to it. */
  rejectRef?: Ref<HTMLButtonElement>;
  /** Whether the no has opened a note field. */
  rejectExpanded?: boolean;
  /**
   * A line read with the answer, drawn right above the buttons and pinned with
   * them on a phone: "Not confirmed, so nothing was allowed." (DOR-4909).
   */
  notice?: string;
}

/**
 * Two worded answers, left-aligned: 32px tall on a desktop, 44px on a phone.
 * On a phone they stack, full width, the yes first; a label too long for its
 * button wraps inside it rather than running past the card's edge.
 *
 * @param props - {@link InboxAnswerButtonsProps}.
 */
export function InboxAnswerButtons({
  approveLabel,
  rejectLabel,
  onApprove,
  onReject,
  disabled,
  canApprove = true,
  rejectRef,
  rejectExpanded,
  notice,
}: InboxAnswerButtonsProps) {
  return (
    // On a phone the Inbox is a bottom sheet, and a long card would push its
    // answer below the fold: the buttons stay pinned to the sheet's bottom
    // while the card is on screen (designer, DOR-3293). The cover is the
    // sheet's own composite fill (its dark-mode lift), else the plain fill.
    <div
      className="mt-2 flex flex-wrap items-center gap-2 max-md:sticky max-md:bottom-0 max-md:bg-[var(--dui-scroll-cover,var(--color-popover))] max-md:py-2 max-sm:flex-col max-sm:items-stretch"
      data-slot="inbox-answer-buttons"
    >
      {/* Next to the decision and the focus, never a screen above it (designer, DOR-4909). */}
      {notice && (
        <p
          role="status"
          className="text-status-warning-fg w-full basis-full text-xs leading-snug font-medium"
        >
          {notice}
        </p>
      )}
      {canApprove && (
        <Button
          type="button"
          size="sm"
          onClick={onApprove}
          disabled={disabled}
          className={WRAPPING}
        >
          {approveLabel}
        </Button>
      )}
      <Button
        ref={rejectRef}
        type="button"
        size="sm"
        variant="secondary"
        onClick={onReject}
        disabled={disabled}
        className={WRAPPING}
        {...(rejectExpanded !== undefined ? { 'aria-expanded': rejectExpanded } : {})}
      >
        {rejectLabel}
      </Button>
    </div>
  );
}

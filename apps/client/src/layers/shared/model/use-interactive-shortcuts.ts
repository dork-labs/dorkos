import { useEffect, useRef } from 'react';

interface UseInteractiveShortcutsOptions {
  /** The currently active interactive tool, or null */
  activeInteraction: {
    type: 'approval' | 'question';
    toolCallId: string;
  } | null;
  /** Callbacks for approval shortcuts */
  onApprove?: () => void;
  onAlwaysAllow?: () => void;
  onDeny?: () => void;
  /** Callbacks for question shortcuts */
  onToggleOption?: (index: number) => void;
  onNavigateOption?: (direction: 'up' | 'down') => void;
  onNavigateQuestion?: (direction: 'prev' | 'next') => void;
  onSubmit?: () => void;
  /** Total options count for bounds checking */
  optionCount?: number;
  /** Current focused option index */
  focusedIndex?: number;
}

/**
 * What keeps Enter for itself while it has focus: controls, text fields, open dialogs, and the cards
 * and lists of other requests. The chat's own prompt is an `ask-card` outside any `ask-list`, so
 * Enter answers it.
 */
const OWNS_ENTER = [
  'button, a[href], summary, [role="button"]',
  'input:not(:disabled), textarea:not(:disabled), select, [contenteditable="true"]',
  '[role="dialog"], [role="alertdialog"]',
  '[data-slot="approval-card"], [data-slot="approval-list"], [data-slot="ask-list"]',
].join(', ');

/** Bind keyboard shortcuts for interactive tool approval and question flows. */
export function useInteractiveShortcuts({
  activeInteraction,
  onApprove,
  onAlwaysAllow,
  onDeny,
  onToggleOption,
  onNavigateOption,
  onNavigateQuestion,
  onSubmit,
  optionCount = 0,
  focusedIndex = 0,
}: UseInteractiveShortcutsOptions) {
  const respondingRef = useRef(false);

  // Reset responding flag when active interaction changes
  useEffect(() => {
    respondingRef.current = false;
  }, [activeInteraction?.toolCallId]);

  useEffect(() => {
    if (!activeInteraction) return;

    function handler(e: KeyboardEvent) {
      // If target is an enabled textarea or input, only handle Enter/Esc
      const target = e.target as HTMLElement;
      const isTextInput =
        (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT') &&
        !(target as HTMLInputElement).disabled;

      if (respondingRef.current) return;

      // Every shortcut below is an unmodified key — bare Enter, Escape, digits,
      // arrows. A modified chord belongs to a window-level shortcut, so let it
      // through untouched: without this, `Cmd/Ctrl+1`–`9` would both switch
      // window tabs and toggle answer option 1, since neither handler stops
      // propagation (DOR-540).
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (activeInteraction!.type === 'approval') {
        // Enter goes to whatever has focus: a menu or a list that used it has already prevented the
        // default by the time it gets here. One press counts once. Escape always means no.
        const owned =
          e.defaultPrevented || (e.target instanceof Element && e.target.closest(OWNS_ENTER));
        if (e.key === 'Enter' && (e.repeat || owned)) return;
        if (e.key === 'Enter' && e.shiftKey) {
          e.preventDefault();
          respondingRef.current = true;
          onAlwaysAllow?.();
        } else if (e.key === 'Enter') {
          e.preventDefault();
          respondingRef.current = true;
          onApprove?.();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          respondingRef.current = true;
          onDeny?.();
        }
        return;
      }

      if (activeInteraction!.type === 'question') {
        // In text input, allow arrows for option navigation + Enter for submit
        if (isTextInput) {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            onSubmit?.();
            return;
          }
          if (e.key === 'ArrowUp') {
            e.preventDefault();
            onNavigateOption?.('up');
            return;
          }
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            onNavigateOption?.('down');
            return;
          }
          // Digits, space, other keys type normally in textarea
          return;
        }

        // Digit keys 1-9 toggle option
        const digit = parseInt(e.key, 10);
        if (digit >= 1 && digit <= 9) {
          e.preventDefault();
          if (digit - 1 < optionCount) {
            onToggleOption?.(digit - 1);
          }
          return;
        }

        switch (e.key) {
          case 'ArrowUp':
            e.preventDefault();
            onNavigateOption?.('up');
            break;
          case 'ArrowDown':
            e.preventDefault();
            onNavigateOption?.('down');
            break;
          case ' ':
            e.preventDefault();
            onToggleOption?.(focusedIndex);
            break;
          case 'ArrowLeft':
          case '[':
            e.preventDefault();
            onNavigateQuestion?.('prev');
            break;
          case 'ArrowRight':
          case ']':
            e.preventDefault();
            onNavigateQuestion?.('next');
            break;
          case 'Enter':
            e.preventDefault();
            onSubmit?.();
            break;
        }
      }
    }

    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [
    activeInteraction,
    onApprove,
    onAlwaysAllow,
    onDeny,
    onToggleOption,
    onNavigateOption,
    onNavigateQuestion,
    onSubmit,
    optionCount,
    focusedIndex,
  ]);
}

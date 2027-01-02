import { useCallback, useEffect, useRef, useState } from 'react';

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
  /** The option cursor's index, or -1 while it is hidden. */
  focusedIndex?: number;
}

/**
 * How long the keyboard has to be quiet before a prompt takes page-wide keys. The prompt takes the
 * message box's place, so it waits for a pause in typing first.
 */
export const QUIET_MS = 1000;

/** The attribute on the wrapper of the one prompt these keys answer: its tool call id. */
const PROMPT_ATTRIBUTE = 'data-prompt-keys-for';

/** A dialog, popover or sheet that is open. */
const OPEN_PANEL = '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]';

/** The keys a question answers to; any other character is somebody typing. */
const QUESTION_KEYS = new Set([...'123456789 []']);

/** Whether a panel that doesn't hold the prompt is open, such as the Inbox. */
function hasPanelOver(toolCallId: string): boolean {
  const prompt = document.querySelector(`[${PROMPT_ATTRIBUTE}="${CSS.escape(toolCallId)}"]`);
  return [...document.querySelectorAll(OPEN_PANEL)].some((panel) => !panel.contains(prompt));
}

/**
 * Where a key was pressed. `page`: nothing has focus, or the prompt's own frame does. `inside`: a
 * control or field in the prompt. `elsewhere`: anything else, which keeps its keys. With nothing
 * focused, an open panel has the keys: it loses focus when what had it goes away.
 */
function placeOf(target: EventTarget | null, toolCallId: string): 'page' | 'inside' | 'elsewhere' {
  if (
    !(target instanceof Element) ||
    target === document.body ||
    target === document.documentElement
  ) {
    return hasPanelOver(toolCallId) ? 'elsewhere' : 'page';
  }
  const prompt = target.closest(`[${PROMPT_ATTRIBUTE}]`);
  if (prompt?.getAttribute(PROMPT_ATTRIBUTE) !== toolCallId) return 'elsewhere';
  return target.matches('[data-slot="ask-card"]') ? 'page' : 'inside';
}

/**
 * Bind keyboard shortcuts for interactive tool approval and question flows.
 *
 * Page-wide keys work only once none has been pressed for {@link QUIET_MS}, counted from when the
 * prompt appears. Answering, typing, a key pressed on any control, and coming back to the window
 * start that wait again.
 *
 * @returns `keysReady`: whether page-wide keys work now, so the prompt shows its key hints only then.
 */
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
}: UseInteractiveShortcutsOptions): { keysReady: boolean } {
  const toolCallId = activeInteraction?.toolCallId;
  const [readyFor, setReadyFor] = useState<string | null>(null);
  const [focusElsewhere, setFocusElsewhere] = useState(false);
  const readyRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  const waitForQuiet = useCallback(() => {
    clearTimeout(timerRef.current);
    readyRef.current = false;
    timerRef.current = setTimeout(() => {
      readyRef.current = true;
      setReadyFor(toolCallId ?? null);
      // Read again here: a control that is removed can drop focus without a word.
      setFocusElsewhere(placeOf(document.activeElement, toolCallId ?? '') === 'elsewhere');
    }, QUIET_MS);
  }, [toolCallId]);

  useEffect(() => {
    if (toolCallId === undefined) return;
    waitForQuiet();
    return () => {
      clearTimeout(timerRef.current);
      // The same prompt can come back, and it waits again then.
      setReadyFor(null);
    };
  }, [toolCallId, waitForQuiet]);

  useEffect(() => {
    if (toolCallId === undefined) return;
    function onFocusMove(e: FocusEvent) {
      const next = e.type === 'focusin' ? e.target : e.relatedTarget;
      setFocusElsewhere(placeOf(next, toolCallId!) === 'elsewhere');
    }
    document.addEventListener('focusin', onFocusMove);
    document.addEventListener('focusout', onFocusMove);
    return () => {
      document.removeEventListener('focusin', onFocusMove);
      document.removeEventListener('focusout', onFocusMove);
    };
  }, [toolCallId]);

  useEffect(() => {
    if (!activeInteraction) return;

    /** Take no page-wide key until the keyboard has been quiet again. */
    function pause() {
      setReadyFor(null);
      waitForQuiet();
    }

    /** Runs first, and sees even the keys a control keeps to itself. */
    function onEveryKey(e: KeyboardEvent) {
      if (readyRef.current && placeOf(e.target, activeInteraction!.toolCallId) === 'page') return;
      pause();
    }

    function handler(e: KeyboardEvent) {
      const place = placeOf(e.target, activeInteraction!.toolCallId);
      const target = e.target instanceof Element ? e.target : null;
      const isTextInput = target?.matches('textarea:not(:disabled), input:not(:disabled)') ?? false;

      if (place === 'elsewhere' || (place === 'page' && !readyRef.current)) return;
      // An Enter that picks a word in a Japanese or Chinese keyboard is not an answer.
      if (e.isComposing) return;

      // Every shortcut below is an unmodified key — bare Enter, Escape, digits,
      // arrows. A modified chord belongs to a window-level shortcut, so let it
      // through untouched: without this, `Cmd/Ctrl+1`–`9` would both switch
      // window tabs and toggle answer option 1, since neither handler stops
      // propagation (DOR-540).
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      // Radix prevents Enter's default on an option; every other prevented key was used.
      const isOption = target?.matches('[role="radio"], [role="checkbox"]') ?? false;
      if (e.defaultPrevented && !isOption) return;
      // A held key is one press, and only moving may repeat.
      if (e.repeat && !e.key.startsWith('Arrow')) return;

      // Somebody typing, not answering: wait for a pause again.
      const isTyping =
        e.key === 'Backspace' ||
        (e.key.length === 1 &&
          !(activeInteraction!.type === 'question' && QUESTION_KEYS.has(e.key)));
      if (place === 'page' && isTyping) {
        pause();
        return;
      }

      if (activeInteraction!.type === 'approval') {
        if (e.key === 'Escape') {
          e.preventDefault();
          pause();
          onDeny?.();
        } else if (e.key === 'Enter' && place === 'page') {
          e.preventDefault();
          pause();
          if (e.shiftKey) onAlwaysAllow?.();
          else onApprove?.();
        }
        return;
      }

      if (activeInteraction!.type === 'question') {
        // A button in the prompt, such as Back, is pressed by its own two keys. An option is
        // picked by Space, unless the arrow keys have put the cursor somewhere.
        if (isOption ? e.key === ' ' && focusedIndex < 0 : target?.closest('button, a[href]')) {
          if (isOption || e.key === 'Enter' || e.key === ' ') return;
        }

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
            onToggleOption?.(Math.max(0, focusedIndex));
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

    document.addEventListener('keydown', onEveryKey, true);
    document.addEventListener('keydown', handler);
    // Keys pressed in another window or an embedded page are never seen here, so coming back waits.
    window.addEventListener('focus', pause);
    return () => {
      document.removeEventListener('keydown', onEveryKey, true);
      document.removeEventListener('keydown', handler);
      window.removeEventListener('focus', pause);
    };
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
    waitForQuiet,
  ]);

  return { keysReady: toolCallId !== undefined && readyFor === toolCallId && !focusElsewhere };
}

// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook, cleanup } from '@testing-library/react';
import { useInteractiveShortcuts } from '../use-interactive-shortcuts';

const callbacks = {
  onApprove: vi.fn(),
  onAlwaysAllow: vi.fn(),
  onDeny: vi.fn(),
  onToggleOption: vi.fn(),
  onNavigateOption: vi.fn(),
  onNavigateQuestion: vi.fn(),
  onSubmit: vi.fn(),
};
type Name = keyof typeof callbacks;

/** Only these were called; everything else about the prompt was left alone. */
function expectOnly(...names: Name[]) {
  const called = (Object.keys(callbacks) as Name[]).filter((n) => callbacks[n].mock.calls.length);
  expect(called.sort()).toEqual(names.sort());
}

/** Let the keyboard be quiet for a while. */
function wait(ms = 5000) {
  act(() => void vi.advanceTimersByTime(ms));
}

/** Press a key straight away. Returns the event, to see whether its default was prevented. */
function press(key: string, on: EventTarget = document.body, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
  act(() => void on.dispatchEvent(event));
  return event;
}

/** Press a key after a pause, as someone who has read the prompt does. */
function pressCalmly(key: string, on?: EventTarget, options?: KeyboardEventInit) {
  wait();
  return press(key, on, options);
}

function setup(
  type: 'approval' | 'question',
  options: { optionCount?: number; focus?: number } = {}
) {
  return renderHook(
    ({ id }) =>
      useInteractiveShortcuts({
        activeInteraction: id === null ? null : { type, toolCallId: id },
        optionCount: options.optionCount ?? 5,
        focusedIndex: options.focus ?? 0,
        ...callbacks,
      }),
    { initialProps: { id: 'tc-1' as string | null } }
  );
}

/** Put markup on the page and return its `data-focus` element. */
function page(html: string) {
  document.body.innerHTML = html;
  return document.querySelector<HTMLElement>('[data-focus]')!;
}

/** The same, inside the prompt the keys answer. */
const inPrompt = (html: string) =>
  page(`<div data-prompt-keys-for="tc-1"><div data-slot="ask-card">${html}</div></div>`);

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('useInteractiveShortcuts', () => {
  it('takes no key when nothing waits', () => {
    const { result, rerender } = setup('approval');
    rerender({ id: null });
    for (const key of ['Enter', 'Escape', '1', 'ArrowUp', ' ']) pressCalmly(key);
    expectOnly();
    expect(result.current.keysReady).toBe(false);
  });

  describe('waits for a quiet keyboard', () => {
    it.each(['approval', 'question'] as const)('takes no key of a sentence (%s)', (type) => {
      const { result } = setup(type);
      for (const key of ['1', ' ', 'a', '[', 'Enter', 'Escape', 'ArrowDown']) {
        wait(900);
        press(key);
      }
      expectOnly();
      expect(result.current.keysReady).toBe(false);

      wait(1000);
      expect(result.current.keysReady).toBe(true);
      press('Enter');
      expectOnly(type === 'approval' ? 'onApprove' : 'onSubmit');
    });

    it.each([
      ['a chord', { metaKey: true }],
      ['a held key', { repeat: true }],
    ])('starts the second again on %s', (_what, options) => {
      setup('approval');
      wait(900);
      press('v', document.body, options);
      wait(900);
      press('Enter');
      expectOnly();
    });

    it('starts the second again on a key pressed in another box', () => {
      const box = page('<textarea data-focus></textarea>');
      setup('approval');
      wait(900);
      press('a', box);
      wait(900);
      press('Enter');
      expectOnly();
    });

    it.each(['approval', 'question'] as const)(
      'stops again when a sentence starts after the pause (%s)',
      (type) => {
        const { result } = setup(type);
        wait();
        press('h');
        expect(result.current.keysReady).toBe(false);
        for (const key of ['i', ' ', '1', 'Enter']) press(key);
        expectOnly();
      }
    );

    it('waits again for the next prompt', () => {
      const { result, rerender } = setup('approval');
      pressCalmly('Enter');
      rerender({ id: 'tc-2' });
      expect(result.current.keysReady).toBe(false);
      press('Enter');
      expect(callbacks.onApprove).toHaveBeenCalledTimes(1);
      pressCalmly('Enter');
      expect(callbacks.onApprove).toHaveBeenCalledTimes(2);
    });

    it('waits again when the same prompt comes back', () => {
      const { result, rerender } = setup('approval');
      wait();
      rerender({ id: null });
      rerender({ id: 'tc-1' });
      expect(result.current.keysReady).toBe(false);
      press('Enter');
      expectOnly();
    });

    it.each([
      ['in the prompt', () => inPrompt('<button data-focus>Back</button>')],
      ['elsewhere', () => page('<input data-focus />')],
    ])('waits again after a key on a control %s, even one it keeps to itself', (_what, draw) => {
      // The press can close the control, which drops focus to the page.
      const control = draw();
      control.addEventListener('keydown', (e) => e.stopPropagation());
      setup('approval');
      pressCalmly('Enter', control);
      press('Enter');
      expectOnly();
    });

    it('waits again when the person comes back to the window', () => {
      const { result } = setup('approval');
      wait();
      act(() => void window.dispatchEvent(new Event('focus')));
      expect(result.current.keysReady).toBe(false);
      press('Enter');
      expectOnly();
    });

    it('answers once for a double press, and again if the answer did not go through', () => {
      setup('approval');
      pressCalmly('Enter');
      press('Enter');
      expect(callbacks.onApprove).toHaveBeenCalledTimes(1);
      pressCalmly('Enter');
      expect(callbacks.onApprove).toHaveBeenCalledTimes(2);
    });

    it('takes keys in the prompt’s own field at once', () => {
      const field = inPrompt('<textarea data-focus></textarea>');
      setup('question');
      press('a', field);
      press('Enter', field);
      expectOnly('onSubmit');
    });
  });

  describe('leaves keys to whatever has focus', () => {
    it.each([
      ['a message box', '<div contenteditable="true" data-focus></div>'],
      ['a text box', '<textarea data-focus></textarea>'],
      ['a button', '<button data-focus>Stop</button>'],
      ['another request card', '<div data-slot="ask-card" tabindex="-1" data-focus></div>'],
      [
        'another chat’s prompt',
        '<div data-prompt-keys-for="tc-9"><div data-slot="ask-card" data-focus></div></div>',
      ],
      ['an open dialog', '<div role="dialog"><h2 tabindex="-1" data-focus>Inbox</h2></div>'],
    ])('takes no key from %s', (_what, html) => {
      const focused = page(html);
      for (const type of ['approval', 'question'] as const) {
        setup(type);
        for (const key of ['Enter', 'Escape', ' ', '1', 'ArrowDown', ']']) {
          expect(pressCalmly(key, focused).defaultPrevented).toBe(false);
        }
        pressCalmly('Enter', focused, { shiftKey: true });
        cleanup();
      }
      expectOnly();
    });

    it.each([
      ['a button', '<button data-focus>Don’t allow</button>'],
      ['words in a button', '<button><span data-focus>Don’t allow</span></button>'],
      ['a link', '<a href="#x" data-focus>Details</a>'],
      ['a field', '<input data-focus />'],
      ['a fold', '<details><summary data-focus>More</summary></details>'],
    ])('leaves Enter to %s in the request, and Escape still refuses', (_what, html) => {
      const focused = inPrompt(html);
      setup('approval');
      expect(pressCalmly('Enter', focused).defaultPrevented).toBe(false);
      pressCalmly('Enter', focused, { shiftKey: true });
      expectOnly();
      pressCalmly('Escape', focused);
      expectOnly('onDeny');
    });

    it('leaves Enter and Space to a button in a question', () => {
      const back = inPrompt('<button data-focus>Back</button>');
      setup('question');
      expect(pressCalmly('Enter', back).defaultPrevented).toBe(false);
      expect(pressCalmly(' ', back).defaultPrevented).toBe(false);
      expectOnly();
    });

    it('leaves an Enter that picks a word while composing', () => {
      const field = inPrompt('<textarea data-focus></textarea>');
      setup('question');
      pressCalmly('Enter', field, { isComposing: true });
      expectOnly();
    });

    it('leaves Space to an option with focus until the arrow keys show a cursor', () => {
      const option = inPrompt('<button role="checkbox" data-focus></button>');
      const { unmount } = setup('question', { focus: -1 });
      expect(pressCalmly(' ', option).defaultPrevented).toBe(false);
      expectOnly();
      unmount();
      setup('question', { focus: 2 });
      pressCalmly(' ', option);
      expect(callbacks.onToggleOption).toHaveBeenCalledExactlyOnceWith(2);
    });

    it('leaves a key something else already used', () => {
      const field = inPrompt('<input data-focus />');
      field.addEventListener('keydown', (e) => e.preventDefault());
      setup('approval');
      pressCalmly('Escape', field);
      expectOnly();
    });

    it('still sends on Enter from an option, which prevents its own Enter', () => {
      const option = inPrompt('<button role="radio" data-focus></button>');
      option.addEventListener('keydown', (e) => e.preventDefault());
      setup('question');
      pressCalmly('Enter', option);
      expectOnly('onSubmit');
    });

    it('says the keys are off while focus is somewhere that keeps them', () => {
      const other = page('<button data-focus>A message</button>');
      const { result } = setup('approval');
      wait();
      expect(result.current.keysReady).toBe(true);
      act(() => other.focus());
      expect(result.current.keysReady).toBe(false);
      act(() => other.blur());
      expect(result.current.keysReady).toBe(true);
    });

    it('answers from the prompt’s own frame', () => {
      page('<div data-prompt-keys-for="tc-1"><div data-slot="ask-card" data-focus></div></div>');
      setup('approval');
      pressCalmly('Enter', document.querySelector('[data-focus]')!);
      expectOnly('onApprove');
    });
  });

  describe('approval', () => {
    it.each([
      ['Enter', {}, 'onApprove'],
      ['Enter', { shiftKey: true }, 'onAlwaysAllow'],
      ['Escape', {}, 'onDeny'],
    ] as const)('%s %o calls %s', (key, options, name) => {
      setup('approval');
      pressCalmly(key, document.body, options);
      expectOnly(name);
    });

    it('never answers on a held key', () => {
      setup('approval');
      pressCalmly('Enter', document.body, { repeat: true });
      pressCalmly('Escape', document.body, { repeat: true });
      expectOnly();
    });
  });

  describe('question', () => {
    it.each([
      ['3', 'onToggleOption', 2],
      [' ', 'onToggleOption', 1],
      ['ArrowUp', 'onNavigateOption', 'up'],
      ['ArrowDown', 'onNavigateOption', 'down'],
      ['ArrowLeft', 'onNavigateQuestion', 'prev'],
      ['[', 'onNavigateQuestion', 'prev'],
      ['ArrowRight', 'onNavigateQuestion', 'next'],
      [']', 'onNavigateQuestion', 'next'],
    ] as const)('%s calls %s with %s', (key, name, value) => {
      setup('question', { focus: 1 });
      pressCalmly(key);
      expect(callbacks[name]).toHaveBeenCalledExactlyOnceWith(value);
      expectOnly(name);
    });

    it('takes its keys as fast as they come, once ready', () => {
      setup('question');
      pressCalmly('ArrowDown');
      press('ArrowDown', document.body, { repeat: true });
      press('2');
      press('Enter');
      expect(callbacks.onNavigateOption).toHaveBeenCalledTimes(2);
      expectOnly('onNavigateOption', 'onToggleOption', 'onSubmit');
    });

    it('ignores a number past the last option', () => {
      setup('question', { optionCount: 2 });
      pressCalmly('3');
      expectOnly();
    });

    it('leaves modified chords to the window shortcuts that own them', () => {
      // DOR-540: Cmd/Ctrl+1-9 switch window tabs.
      setup('question');
      pressCalmly('1', document.body, { metaKey: true });
      pressCalmly('2', document.body, { ctrlKey: true });
      pressCalmly('Enter', document.body, { metaKey: true });
      expectOnly();
    });

    it('in its own field, only up, down and Enter are shortcuts', () => {
      const field = inPrompt('<textarea data-focus></textarea>');
      setup('question');
      for (const key of ['1', ' ', 'ArrowLeft', '[']) press(key, field);
      press('Enter', field, { shiftKey: true });
      expectOnly();
      press('ArrowUp', field);
      press('ArrowDown', field);
      expect(callbacks.onNavigateOption.mock.calls).toEqual([['up'], ['down']]);
      press('Enter', field);
      expect(callbacks.onSubmit).toHaveBeenCalledTimes(1);
    });
  });
});

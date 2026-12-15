// @vitest-environment jsdom
/**
 * "Make a to-do" from a message (DOR-3088): opening it records the message before the dialog
 * mounts.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { makeTodoDialogState, makeTodoSource, useMakeTodoAction } from '../model/make-todo';

afterEach(() => {
  makeTodoDialogState.set(false);
});

describe('useMakeTodoAction', () => {
  it('opens the dialog for that message', () => {
    const { result } = renderHook(() => useMakeTodoAction('entry-1', 'Renew the domain'));
    act(() => result.current());
    expect(makeTodoDialogState.getSnapshot()).toBe(true);
    expect(makeTodoSource()).toEqual({ entryId: 'entry-1', text: 'Renew the domain' });
  });
});

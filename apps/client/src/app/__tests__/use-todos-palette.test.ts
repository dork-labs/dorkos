// @vitest-environment jsdom
/**
 * New to-do in the command palette (DOR-3088): there while the app is mounted, gone after.
 */
import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

vi.mock('@/layers/features/todos', () => ({ openNewTodo: vi.fn() }));

import { useExtensionRegistry } from '@/layers/shared/model';
import { useTodosPalette } from '../use-todos-palette';

const rows = () =>
  useExtensionRegistry
    .getState()
    .getContributions('command-palette.items')
    .map((item) => item.id);

describe('useTodosPalette', () => {
  it('adds New to-do while mounted, and takes it away on unmount', () => {
    const { unmount } = renderHook(() => useTodosPalette());
    expect(rows()).toContain('new-todo');
    unmount();
    expect(rows()).not.toContain('new-todo');
  });
});

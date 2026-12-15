/**
 * "New to-do" in the command palette (DOR-3088).
 *
 * Registered here, in the app layer, because it joins two features that may not import each
 * other: the palette's rows and handlers, and the to-dos' dialog.
 *
 * @module app/use-todos-palette
 */
import { useEffect } from 'react';
import {
  registerPaletteCommandHandler,
  unregisterPaletteCommandHandler,
} from '@/layers/features/command-palette';
import { openNewTodo } from '@/layers/features/todos';
import { useExtensionRegistry } from '@/layers/shared/model';

/** The palette action New to-do runs. */
const NEW_TODO_ACTION = 'newTodo';

/** Put the palette's New to-do row in place while the app is mounted. */
export function useTodosPalette(): void {
  useEffect(() => {
    registerPaletteCommandHandler(NEW_TODO_ACTION, openNewTodo);
    const unregister = useExtensionRegistry.getState().register('command-palette.items', {
      id: 'new-todo',
      label: 'New to-do',
      icon: 'Plus',
      action: NEW_TODO_ACTION,
      category: 'quick-action',
      keywords: ['todo', 'to do', 'remind'],
    });
    return () => {
      unregister();
      unregisterPaletteCommandHandler(NEW_TODO_ACTION);
    };
  }, []);
}

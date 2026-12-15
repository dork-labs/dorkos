/**
 * An agent's open to-dos in its own order, the order they start in (ADR 261214-165920, DOR-5705).
 * On your own agent each row moves: drag it by its grip, press ⌥↑ / ⌥↓ on the grip, or Space and
 * the arrows. The new order shows at once and is saved as each row's rank.
 *
 * @module features/todos/ui/RankedOpenTodos
 */
import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { useReducedMotion } from 'motion/react';
import { GripVertical } from 'lucide-react';
import { toast } from 'sonner';
import type { TodoPromiseListItem as TodoPromise } from '@dorkos/shared/todo-promise-schemas';
import { useMoveTodos } from '@/layers/entities/todo';
import { cn } from '@/layers/shared/lib';
import { planMove } from '../lib/todo-rank';
import { usePrefersLongPress } from '../model/use-prefers-long-press';

/** What a row is drawn with when it moves. */
interface RankedRowParts {
  /** The grip to drag it by. */
  handle?: ReactNode;
  /** The row's node. */
  rowRef?: (node: HTMLLIElement | null) => void;
  /** Where a drag has moved it to. */
  style?: CSSProperties;
  /** Whether it is the one being dragged. */
  dragging?: boolean;
}

/** Props for {@link RankedOpenTodos}. */
export interface RankedOpenTodosProps {
  /** The open to-dos, already in the agent's order. */
  rows: readonly TodoPromise[];
  /** Whether this person may move them: only on their own agent. */
  movable: boolean;
  /** Draw one row, with its drag parts when it moves. */
  renderRow: (todoPromise: TodoPromise, parts: RankedRowParts) => ReactNode;
}

/** The open to-dos, in order; movable on your own agent. */
export function RankedOpenTodos({ rows, movable, renderRow }: RankedOpenTodosProps) {
  const move = useMoveTodos();
  const [announcement, setAnnouncement] = useState('');
  const touch = usePrefersLongPress();
  // The grip that moved keeps focus: a row moving down is put back in the page, which blurs it.
  // Put back before the browser paints, once the new order is drawn.
  const refocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    const id = refocus.current;
    if (!id) return;
    refocus.current = null;
    document.querySelector<HTMLElement>(`[data-todo-grip="${CSS.escape(id)}"]`)?.focus();
  }, [rows]);
  const sensors = useSensors(
    // A few pixels of travel first, so a click on the grip is not a drag.
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    // A long press, the same as the To-dos page's own list.
    useSensor(TouchSensor, { activationConstraint: { delay: 300, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );
  const sortable = movable && rows.length > 1;

  function moveTo(from: number, to: number) {
    // A second move planned before the first is saved would read stale keys.
    if (move.isPending || from === to) return;
    const changes = planMove(rows, from, to);
    if (changes === null) {
      toast.error('That to-do can’t move there. Try another spot.');
      return;
    }
    const order = rows.map((row) => row.id);
    const [moved] = order.splice(from, 1);
    order.splice(to, 0, moved!);
    move.mutate({ order, changes });
    refocus.current = moved!;
    setAnnouncement(`Moved to position ${to + 1} of ${rows.length}.`);
  }

  function onDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return;
    const from = rows.findIndex((row) => row.id === active.id);
    const to = rows.findIndex((row) => row.id === over.id);
    if (from !== -1 && to !== -1) moveTo(from, to);
  }

  const list = (
    <ul className="flex flex-col" aria-label="Open to-dos" aria-busy={move.isPending || undefined}>
      {rows.map((row, index) =>
        sortable ? (
          <SortableRow
            key={row.id}
            todoPromise={row}
            onMove={(by) => moveTo(index, Math.min(Math.max(index + by, 0), rows.length - 1))}
            touch={touch}
            renderRow={renderRow}
          />
        ) : (
          <RowWithoutGrip key={row.id} todoPromise={row} renderRow={renderRow} />
        )
      )}
    </ul>
  );

  if (!sortable) return list;
  return (
    <>
      <p role="status" className="sr-only">
        {announcement}
      </p>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={onDragEnd}
        accessibility={{ announcements: announcementsFor(rows) }}
      >
        <SortableContext items={rows.map((row) => row.id)} strategy={verticalListSortingStrategy}>
          {list}
        </SortableContext>
      </DndContext>
    </>
  );
}

/** What a screen reader hears while a row is dragged: its title and place, never its id. */
function announcementsFor(rows: readonly TodoPromise[]): Announcements {
  const title = (id: string | number) => rows.find((row) => row.id === id)?.what ?? 'To-do';
  const place = (id: string | number | undefined) =>
    rows.findIndex((row) => row.id === id) + 1 || undefined;
  return {
    onDragStart: ({ active }) => `Picked up ${title(active.id)}.`,
    onDragOver: ({ active, over }) =>
      over ? `${title(active.id)} is over position ${place(over.id)}.` : `${title(active.id)}.`,
    // The move's own status line says where it landed.
    onDragEnd: () => undefined,
    onDragCancel: ({ active }) => `${title(active.id)} stayed where it was.`,
  };
}

/** A row that does not move. */
function RowWithoutGrip({
  todoPromise,
  renderRow,
}: {
  todoPromise: TodoPromise;
  renderRow: RankedOpenTodosProps['renderRow'];
}) {
  return <>{renderRow(todoPromise, {})}</>;
}

/** A row with a grip, moved by drag or keyboard. */
function SortableRow({
  todoPromise,
  onMove,
  touch,
  renderRow,
}: {
  todoPromise: TodoPromise;
  onMove: (by: -1 | 1) => void;
  /** The main pointer is a finger: the grip is always there, a finger's reach. */
  touch: boolean;
  renderRow: RankedOpenTodosProps['renderRow'];
}) {
  const {
    setNodeRef,
    setActivatorNodeRef,
    attributes,
    listeners,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: todoPromise.id });
  // Under reduced motion a move is instant, a drag's settle included.
  const reducedMotion = useReducedMotion() === true;

  // ⌥↑ / ⌥↓ move it at once; every other key goes on to the drag's own keyboard handling.
  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      onMove(event.key === 'ArrowUp' ? -1 : 1);
      return;
    }
    listeners?.onKeyDown?.(event);
  }

  return (
    <>
      {renderRow(todoPromise, {
        rowRef: setNodeRef,
        dragging: isDragging,
        style: {
          // Up and down only: a list row never leaves its column.
          transform: transform ? `translate3d(0, ${Math.round(transform.y)}px, 0)` : undefined,
          transition: reducedMotion ? undefined : transition,
        },
        handle: (
          <button
            type="button"
            ref={setActivatorNodeRef}
            data-todo-grip={todoPromise.id}
            {...attributes}
            {...listeners}
            onKeyDown={onKeyDown}
            aria-label={`Move ${todoPromise.what}`}
            aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
            className={cn(
              'focus-ring text-muted-foreground hover:text-foreground flex shrink-0 cursor-grab touch-none items-center justify-center rounded-md transition-opacity',
              touch
                ? '-my-2 size-11'
                : // Out of the way until wanted: it shows on hover, or when the grip has focus.
                  '-my-1 size-7 opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100'
            )}
          >
            <GripVertical aria-hidden className="size-(--size-icon-sm)" />
          </button>
        ),
      })}
    </>
  );
}
